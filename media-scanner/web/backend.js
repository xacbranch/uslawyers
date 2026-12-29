// Who reads the covers, where prices come from and where the pile is kept. Same interface each time:
//   server: `npm start`, Claude reads through your API account, real eBay listings, saved to data/scans.json
//   claude: a claude.ai page, Claude reads and searches the web for prices, saved to the page's database
//   none:   neither is there; typed titles, the library check and eBay links still work

import { READING_FORMAT, cleanKind, cleanReading, cleanText, readingPrompt } from './reading.js';

const toJpeg = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
const stopError = (message) => Object.assign(new Error(message), { stop: true });

export async function connect({ onItems, onProblem }) {
  const status = await fetch('api/status').then((r) => r.json()).catch(() => null);
  if (status?.app === 'media-scanner') return server(status, onItems, onProblem);
  if (window.claude?.use) return claudePage(onItems, onProblem);
  return browserOnly(onItems);
}

function saveAs(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- your own server ----------

async function server(status, onItems, onProblem) {
  onItems(await fetch('api/scans').then((r) => r.json()));
  if (!status.ebay) onProblem('No eBay keys on the server yet, so titles will fill in without eBay prices.');
  let writing = Promise.resolve();
  const put = (_, all) => (writing = writing.catch(() => {}).then(async () => {
    const res = await fetch('api/scans', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(all) });
    if (!res.ok) throw new Error('not saved');
  }));
  const DOWN = 'The scanner server is not answering. Check that it is still running.';
  return {
    batch: 1,
    async read(view) {
      const image = view.toDataURL('image/jpeg', 0.85).split(',')[1];
      const res = await fetch('api/read', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image, width: view.width, height: view.height }),
      }).catch(() => { throw stopError(DOWN); });
      const body = await res.json();
      if (!res.ok) throw Object.assign(new Error(body.error), { stop: body.stop });
      return cleanReading(body.items, view.width, view.height);
    },
    async price([item]) {
      const query = new URLSearchParams(item.code ? { q: item.code } : { title: item.title, creator: item.creator, kind: item.kind });
      const res = await fetch(`api/lookup?${query}`).catch(() => null);
      if (!res?.ok) throw stopError(DOWN);
      return [await res.json()];
    },
    save: put, remove: put, download: async (name, text) => saveAs(name, text),
  };
}

// ---------- a page on claude.ai ----------

const PRICING = `You price second-hand media for someone deciding what to sell in the United States.
The entries below were read off covers and spines by a camera, or typed, so a name may be slightly off. For each one, search the web to:
1. Confirm the product. Correct small misreadings. For a barcode or ISBN, never guess from the number. If no search result matches, set "title" to null.
2. Find what used copies in that format go for in US dollars, postage included. Prefer recent sold prices; otherwise current asking prices.
   Only give prices you saw in search results. If you saw none, set "price" to null.

Reply with only a JSON array, one object per entry:
[{"id": 1, "title": "title without format words", "creator": "artist, author or director", "year": 1994,
  "kind": "book | cd | dvd | bluray | vinyl | game | other",
  "price": {"low": 4.5, "mid": 7, "high": 12, "basis": "sold | asking"},
  "sources": [{"title": "short page name", "url": "https://..."}]}]
"sources" are the pages the prices came from, at most 3.

Entries:
`;

const FAILED = {
  not_granted: 'This page is not allowed to use Claude, so it cannot read covers or prices. Reload it and choose Allow.',
  sampling_disabled: 'Claude is not available to pages on this account, so covers cannot be read here.',
  rate_limited: 'Claude needs a break: too much at once, or your usage limit. Wait a little, then carry on.',
  session_expired: 'You have been signed out of Claude. Sign in again, then reload this page.',
  web_search_unavailable: 'Web search is off here, so items cannot be priced. The library check and eBay links still work.',
  images_unavailable: 'This view cannot send pictures to Claude, so covers cannot be read here.',
};
const failure = (e, fallback) => Object.assign(new Error(FAILED[e?.code] ?? fallback), { stop: e?.code in FAILED });

const dollars = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n) * 100) / 100 : null);

/** Trust nothing in the reply's shape, and drop any price that names no page it came from. */
export function cleanAnswer(raw) {
  const sources = (Array.isArray(raw?.sources) ? raw.sources : [])
    .filter((s) => /^https:\/\//.test(s?.url)).slice(0, 3).map((s) => ({ title: cleanText(s.title, 60), url: s.url }));
  const low = dollars(raw?.price?.low) ?? dollars(raw?.price?.mid);
  const mid = dollars(raw?.price?.mid) ?? low;
  return {
    title: cleanText(raw?.title), creator: cleanText(raw?.creator), year: Number.isInteger(raw?.year) ? raw.year : null,
    kind: cleanKind(raw?.kind), sources,
    price: low && sources.length
      ? { low, mid, high: dollars(raw.price.high) ?? mid, count: null, basis: raw.price.basis === 'sold' ? 'sold' : 'asking', source: 'Web search' }
      : null,
  };
}

async function claudePage(onItems, onProblem) {
  const [db, sample, downloads] = await Promise.all(['db', 'sample', 'downloads'].map((n) => window.claude.use(n).catch(() => null)));
  const can = (sample && await sample.limits().catch(() => null)) || {};
  if (!can.images) onProblem('Claude cannot read covers in this view. Open the page while signed in to claude.ai, in Safari or Chrome.');
  else if (!can.webSearch) onProblem(FAILED.web_search_unavailable);

  const store = db ? databaseStore(db, onItems, onProblem) : browserStore(onItems);
  return {
    batch: 3,
    confirms: true, // the search corrects a misread name; eBay listing titles are too messy to
    read: can.images ? async (view, { careful }) => {
      const prompt = readingPrompt(view.width, view.height) + READING_FORMAT;
      try {
        const answer = await sample.json(prompt, { images: [await toJpeg(view)], modelTier: careful ? 'default' : 'quick', cache: false });
        return cleanReading(answer, view.width, view.height);
      } catch (e) { throw failure(e, 'Claude could not read that view. Trying again.'); }
    } : null,
    price: can.webSearch ? async (batch) => {
      const entries = batch.map((item, i) => (item.code ? { id: i + 1, barcode: item.code } : { id: i + 1, title: item.title, creator: item.creator, kind: item.kind }));
      let answer;
      try { answer = await sample.json(PRICING + JSON.stringify(entries), { webSearch: true }); }
      catch (e) { throw failure(e, 'That price lookup failed. Try pricing it again.'); }
      const list = Array.isArray(answer) ? answer : [answer];
      return entries.map(({ id }) => cleanAnswer(list.find((a) => Number(a?.id) === id)));
    } : null,
    ...store,
    download: async (name, body) => {
      if (!downloads) throw new Error('unavailable');
      await downloads.save({ filename: name, data: body });
    },
  };
}

function databaseStore(db, onItems, onProblem) {
  const scans = db.collection('scans');
  const slow = setTimeout(() => onProblem('Your saved pile is taking a while to load. New scans still work.'), 10000);
  scans.onSnapshot((snap) => {
    if (!snap.metadata.fromCache) clearTimeout(slow);
    onItems(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
  }, () => { clearTimeout(slow); onProblem('Your saved pile could not be loaded. New scans may not be kept.'); });

  const writing = new Map(); // one write at a time per document
  const after = (id, job) => {
    const next = (writing.get(id) ?? Promise.resolve()).catch(() => {}).then(job);
    writing.set(id, next);
    return next;
  };
  return {
    save: (item) => after(item.id, () => scans.doc(item.id).set(JSON.parse(JSON.stringify(item)))),
    remove: (ids) => Promise.all(ids.map((id) => after(id, () => scans.doc(id).delete()))),
  };
}

// ---------- neither ----------

function browserStore(onItems) {
  try { onItems(JSON.parse(localStorage.getItem('scans')) ?? []); } catch { onItems([]); }
  const put = async (_, all) => localStorage.setItem('scans', JSON.stringify(all));
  return { save: put, remove: put };
}

const browserOnly = (onItems) => ({ batch: 1, read: null, price: null, ...browserStore(onItems), download: async (name, text) => saveAs(name, text) });
