import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLookup } from '../src/lookup.js';
import { createHandler } from '../src/server.js';
import { isSameItem, kindOf, totalPrice, typicalTitle } from '../src/ebay.js';
import { createReader } from '../src/read.js';

const listing = (title, price, postage, category = 'CDs') => ({
  title, price: { value: String(price) }, categories: [{ categoryName: category }],
  ...(postage != null && { shippingOptions: [{ shippingCost: { value: String(postage) } }] }),
});

/** A stand-in for the network. `routes` maps a host to a function of the URL. */
function fakeFetch(routes, calls = []) {
  return async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, init });
    const answer = await (routes[u.hostname] ?? (() => null))(u, init);
    return answer == null ? new Response('{}', { status: 503 }) : Response.json(answer);
  };
}
const ebayRoute = (search) => (u) => (u.pathname.includes('oauth2') ? { access_token: 'T', expires_in: 7200 } : { itemSummaries: search(u) });
const env = { EBAY_CLIENT_ID: 'id', EBAY_CLIENT_SECRET: 'secret' };

test('a CD is named by MusicBrainz and priced by UPC with postage', async () => {
  const calls = [];
  const fetch = fakeFetch({
    'musicbrainz.org': () => ({ releases: [{ title: 'Dummy', date: '1994-10-17', 'artist-credit': [{ name: 'Portishead' }], media: [{ format: 'CD' }] }] }),
    'api.ebay.com': ebayRoute(() => [listing('Dummy', 5, 4), listing('Dummy CD', 6, 0), listing('Dummy', 8, 4), listing('LOT of 20 CDs', 90, 0)]),
  }, calls);
  const { lookup } = createLookup({ env, fetch });
  const item = await lookup('720642855324');
  assert.equal(item.title, 'Dummy');
  assert.equal(item.kind, 'cd');
  assert.deepEqual([item.price.count, item.price.mid, item.price.basis], [3, 9, 'asking']);
  const search = calls.find((c) => c.url.pathname.includes('item_summary'));
  assert.equal(search.url.searchParams.get('gtin'), '720642855324');
  assert.equal(search.init.headers.Authorization, 'Bearer T');
  await lookup('720642855324');
  assert.equal(calls.filter((c) => c.url.pathname.includes('item_summary')).length, 1, 'second lookup is cached');
});

test('an ISBN is searched as a keyword, then by title when few listings carry it', async () => {
  const seen = [];
  const fetch = fakeFetch({
    'openlibrary.org': () => ({ docs: [{ title: 'Fantastic Mr Fox', author_name: ['Roald Dahl'], first_publish_year: 1970 }] }),
    'api.ebay.com': ebayRoute((u) => {
      seen.push(Object.fromEntries(u.searchParams));
      return u.searchParams.get('q') === '9780140328721' ? [listing('Fox', 5, 0)] : [1, 2, 3, 4].map((n) => listing('Fantastic Mr. Fox by Roald Dahl', n + 4, 0));
    }),
  });
  const item = await createLookup({ env, fetch }).lookup('0140328726');
  assert.equal(seen[0].gtin, undefined);
  assert.equal(seen[1].q, 'Fantastic Mr Fox Roald Dahl');
  assert.equal(seen[1].category_ids, '261186');
  assert.equal(item.price.matchedBy, 'title');
});

test('a DVD that no catalogue knows takes its name from the listings', async () => {
  const fetch = fakeFetch({
    'musicbrainz.org': () => ({ releases: [] }),
    'api.ebay.com': ebayRoute(() => [listing('Heat (DVD, 1999)', 5, 0, 'DVDs & Blu-ray Discs'), listing('Heat DVD 1999 Pacino', 6, 0, 'DVDs & Blu-ray Discs'), listing('RARE!! wow', 7, 0)]),
  });
  const item = await createLookup({ env, fetch }).lookup('085391419228');
  assert.match(item.title, /^Heat/);
  assert.equal(item.kind, 'dvd');
});

test('one source being down does not lose the other, and is not cached', async () => {
  const fetch = fakeFetch({ 'api.ebay.com': ebayRoute(() => [listing('Dummy', 5, 0), listing('Dummy', 6, 0), listing('Dummy', 7, 0)]) });
  const { lookup } = createLookup({ env, fetch });
  const item = await lookup('720642855324');
  assert.equal(item.price.count, 3);
  assert.equal(item.warnings.length, 1);
  assert.notEqual(await lookup('720642855324'), item);
});

test('listing helpers', () => {
  assert.equal(totalPrice(listing('x', 5)), 5);
  assert.equal(typicalTitle(['aaa bbb', 'Heat DVD', 'Heat DVD 1999']), 'Heat DVD');
  assert.equal(kindOf([listing('x', 1, 0, 'Vinyl Records')]), 'vinyl');
});

test('server serves the page, stores the pile, and stays inside its folders', async (t) => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'scan-'));
  writeFileSync(path.join(dataDir, 'key.pem'), 'secret');
  const handler = createHandler({ lookup: async (q) => (typeof q === 'string' ? { title: q } : q), read: async (v) => { if (v.image === 'bad') throw Object.assign(new Error('no'), { stop: true }); return [{ title: 'Read' }]; }, hasEbay: true, dataDir, webDir: path.resolve(import.meta.dirname, '../web') });
  const server = http.createServer(handler).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const { port } = server.address();
  const get = (p, init) => fetch(`http://127.0.0.1:${port}${p}`, init);
  // fetch() tidies "../" away, so send these paths untouched.
  const raw = (p) => new Promise((r) => http.get({ port, host: '127.0.0.1', path: p }, (res) => { res.resume(); r(res.statusCode); }));

  assert.match(await (await get('/')).text(), /Shelf scanner/);
  assert.equal((await (await get('/api/lookup?q=Heat')).json()).title, 'Heat');
  assert.deepEqual(await (await get('/api/scans')).json(), []);
  assert.equal((await get('/api/scans', { method: 'PUT', body: '[]' })).status, 400);
  assert.deepEqual(await (await get('/api/lookup?title=Heat&creator=Mann&kind=dvd')).json(), { title: 'Heat', creator: 'Mann', kind: 'dvd' });
  const post = (body) => get('/api/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.deepEqual(await (await post({ image: 'aGk=', width: 10, height: 10 })).json(), { items: [{ title: 'Read' }] });
  assert.deepEqual(await (await post({ image: 'bad', width: 10, height: 10 })).json(), { error: 'no', stop: true });
  assert.equal((await post({ width: 1 })).status, 400);
  await get('/api/scans', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '[{"id":"1"}]' });
  assert.deepEqual(await (await get('/api/scans')).json(), [{ id: '1' }]);
  for (const p of ['/../package.json', '/..%2fbin/scan.js', '/../data/key.pem', '/key.pem', '/%2e%2e/.env']) assert.equal(await raw(p), 404, p);
});

test('an item read from its cover is priced by name, ignoring near misses', async () => {
  const seen = [];
  const fetch = fakeFetch({ 'api.ebay.com': ebayRoute((u) => {
    seen.push(Object.fromEntries(u.searchParams));
    return [listing('Portishead - Dummy (CD 1994)', 6, 4), listing('Portishead Third CD', 50, 0), listing('Crash Test Dummy CD', 60, 0), listing('DUMMY by Portishead', 8, 4)];
  }) });
  const item = await createLookup({ env, fetch }).lookup({ title: 'Dummy', creator: 'Portishead', kind: 'cd' });
  assert.deepEqual([seen[0].q, seen[0].category_ids], ['Dummy Portishead', '176984']);
  assert.deepEqual([item.price.count, item.price.low, item.price.high], [2, 10.5, 11.5]);
  assert.ok(isSameItem('Heat [DVD] Al Pacino', { title: 'Heat', creator: 'Michael Mann', kind: 'dvd' }));
});

test('the reader sends the frame and checks what comes back', async () => {
  let sent;
  const reply = (stop_reason, items) => ({ stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ items }) }] });
  const client = (r) => ({ beta: { messages: { create: async (body) => { sent = body; return r; } } } });
  const good = reply('end_turn', [{ title: 'Heat', creator: 'Michael Mann', kind: 'dvd', box: { left: 0, top: 0, right: 50, bottom: 70 } }]);
  assert.equal((await createReader(client(good))({ image: 'aGk=', width: 100, height: 100 }))[0].title, 'Heat');
  assert.equal(sent.messages[0].content[0].source.data, 'aGk=');
  assert.match(sent.messages[0].content[1].text, /100 x 100 pixels/);
  await assert.rejects(createReader(client(reply('refusal', [])))({ image: '', width: 1, height: 1 }), /could not read/);
});
