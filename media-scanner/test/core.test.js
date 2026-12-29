import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReference, matchReference, netOf, norm, parseCode, parseCsv, summarise, toCsv, valueOf } from '../web/core.js';
import { cleanAnswer } from '../web/backend.js';

test('parseCode accepts the codes found on media and rejects misreads', () => {
  assert.deepEqual(parseCode('978-0-14-032872-1'), { code: '9780140328721', type: 'isbn' });
  assert.deepEqual(parseCode('0140328726'), { code: '9780140328721', type: 'isbn' });
  assert.deepEqual(parseCode('080442957X'), { code: '9780804429573', type: 'isbn' });
  assert.deepEqual(parseCode('0720642442524'), { code: '720642442524', type: 'upc' });
  assert.deepEqual(parseCode('4006381333931'), { code: '4006381333931', type: 'ean' });
  assert.deepEqual(parseCode('04252614'), { code: '042100005264', type: 'upc' });
  assert.equal(parseCode('9780140328722'), null);
  assert.equal(parseCode('720642442525'), null);
  assert.equal(parseCode('Dummy'), null);
  assert.equal(parseCode(''), null);
});

test('CSV round trip keeps quotes, commas and newlines', () => {
  const rows = [['a', 'b,c'], ['say "hi"', 'x\ny'], ['1', '']];
  assert.deepEqual(parseCsv(toCsv(rows)), rows);
  assert.deepEqual(parseCsv('\uFEFFx,y\n\n1,2'), [['x', 'y'], ['1', '2']]);
  assert.equal(toCsv([['=1+1', -3]]), "'=1+1,-3\r\n");
});

test('norm drops edition noise but keeps different albums apart', () => {
  assert.equal(norm('Generation X (2002 Remaster)'), norm('Generation X'));
  assert.equal(norm('Dummy - Deluxe Edition'), 'dummy');
  assert.equal(norm('The Cardigans'), 'cardigans');
  assert.equal(norm('Beyoncé'), 'beyonce');
  assert.notEqual(norm('Greatest Hits'), norm('Greatest Hits Vol. 2'));
  assert.equal(norm('÷'), '÷');
  assert.equal(norm('( )'), '( )');
});

const SPOTIFY = `Track name,Artist name,Album,Playlist name,Type,ISRC,Spotify - id
Roads,Portishead,Dummy,Favorite Songs,Favorite,A1,id1
Roads,Portishead,Dummy,Rainy,Playlist,A1,id1
Glory Box,Portishead,Dummy (Remastered),Rainy,Playlist,A2,id2
Girl,"Crosby, Stills & Nash",Greatest Hits,X,Playlist,A3,id3
Dune,Someone,Dune,X,Playlist,A4,id4
Song A,Artist A,Pulp Fiction Songs,X,Playlist,A5,id5
Song B,Artist B,Pulp Fiction Songs,X,Playlist,A6,id6`;

test('Spotify export groups by album and counts each track once', () => {
  const ref = buildReference(SPOTIFY);
  const hit = matchReference(ref, { title: 'Dummy', creator: 'Portishead', kind: 'cd' });
  assert.equal(hit.level, 'exact');
  assert.equal(hit.tracks, 2);
  assert.equal(matchReference(ref, { title: 'Greatest Hits', creator: 'Crosby, Stills & Nash', kind: 'cd' }).level, 'exact');
  assert.equal(matchReference(ref, { title: 'Greatest Hits', creator: 'Queen', kind: 'cd' }), null);
  assert.deepEqual(matchReference(ref, { title: 'Third', creator: 'Portishead', kind: 'cd' }).level, 'creator');
  assert.equal(matchReference(ref, { title: 'Pulp Fiction Songs', creator: 'Various Artists', kind: 'cd' }).tracks, 2);
  assert.equal(matchReference(ref, { title: 'Dune', creator: 'Someone', kind: 'book' }), null);
});

test('a price list with barcodes sets the value', () => {
  const ref = buildReference('Barcode,Title,Price\n0140328726,Matilda,$8.50\n');
  const match = matchReference(ref, { code: '9780140328721', kind: 'book' });
  assert.equal(match.price, 8.5);
  assert.deepEqual(valueOf({ match, price: { low: 40, basis: 'asking' } }).basis, 'csv');
  assert.throws(() => buildReference('foo,bar\n1,2'), /No title/);
});

test('value prefers sold evidence and asks fees to be covered', () => {
  assert.deepEqual(summarise([10, 20, 30, 40, 50, 0, NaN]), { count: 5, low: 20, mid: 30, high: 40 });
  assert.equal(summarise([]), null);
  assert.equal(netOf(20), 11.54);
  assert.equal(netOf(10), 3.17);
  const price = { low: 20, mid: 30, high: 40, basis: 'asking' };
  assert.equal(valueOf({ price }).total, 20);
  assert.equal(valueOf({ price: { ...price, basis: 'sold' } }).total, 30);
  assert.equal(valueOf({ price, soldPrice: 6 }).list, false);
  assert.equal(valueOf({}).list, null);
});

test('a web answer without a source loses its price', () => {
  const raw = { title: 'Dummy', creator: 'Portishead', kind: 'cd', price: { low: 5, mid: 8, high: 12, basis: 'sold' }, sources: [{ title: 'x', url: 'https://a.example/1' }] };
  assert.equal(cleanAnswer(raw).price.mid, 8);
  assert.equal(cleanAnswer({ ...raw, sources: [] }).price, null);
  assert.equal(cleanAnswer({ ...raw, sources: [{ url: 'javascript:alert(1)' }] }).price, null);
  assert.deepEqual(cleanAnswer(null).title, '');
  assert.equal(cleanAnswer({ ...raw, kind: '<b>' }).kind, 'other');
});
