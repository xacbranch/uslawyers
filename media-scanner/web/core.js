// Shared by the web page, the server and the command line. No dependencies, no I/O.

// ---------- barcodes ----------

function checkDigit(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

const validGtin = (d) => checkDigit(d.slice(0, -1)) === d.at(-1);

function isbn10to13(isbn) {
  const sum = [...isbn].reduce((s, c, i) => s + (c === 'X' ? 10 : Number(c)) * (10 - i), 0);
  if (sum % 11) return null;
  const body = '978' + isbn.slice(0, 9);
  return body + checkDigit(body);
}

function expandUpcE(code) {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const [n, a, b, c, d, e, f, check] = code;
  const body = f <= '2' ? `${n}${a}${b}${f}0000${c}${d}${e}`
    : f === '3' ? `${n}${a}${b}${c}00000${d}${e}`
    : f === '4' ? `${n}${a}${b}${c}${d}00000${e}`
    : `${n}${a}${b}${c}${d}${e}0000${f}`;
  return checkDigit(body) === check ? body + check : null;
}

/**
 * Turn a scanned or typed code into {code, type}, or null when it is not a valid one.
 * type is 'isbn' (always 13 digits), 'upc' (12) or 'ean' (13 or 8).
 */
export function parseCode(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  if (/^\d{9}[\dX]$/.test(s)) {
    const code = isbn10to13(s);
    return code && { code, type: 'isbn' };
  }
  if (!/^\d+$/.test(s)) return null;
  if (s.length === 13 && validGtin(s)) {
    // 979-0 is printed music (ISMN), not a book.
    if (s.startsWith('978') || (s.startsWith('979') && s[3] !== '0')) return { code: s, type: 'isbn' };
    return s[0] === '0' ? { code: s.slice(1), type: 'upc' } : { code: s, type: 'ean' };
  }
  if (s.length === 12 && validGtin(s)) return { code: s, type: 'upc' };
  if (s.length === 8) {
    const upc = expandUpcE(s);
    if (upc) return { code: upc, type: 'upc' };
    if (validGtin(s)) return { code: s, type: 'ean' };
  }
  return null;
}

// ---------- CSV ----------

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((v) => v.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((v) => v.trim())) rows.push(row);
  return rows;
}

/** `safe` stops a spreadsheet from running a title that starts like a formula. */
export function toCsv(rows, { safe = true } = {}) {
  return rows.map((r) => r.map((v) => {
    let s = String(v ?? '');
    if (safe && typeof v === 'string' && /^[=+\-@\t]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  }).join(',')).join('\r\n') + '\r\n';
}

// ---------- reference library ----------

const EDITION = /\b(deluxe|expanded|remaster(ed)?|anniversary|edition|version|reissue|bonus|special|collector'?s|legacy|explicit|mono|stereo|original (motion picture |television )?soundtrack|ost|ep)\b/i;

/** Normalise a title or name so that "Generation X (2002 Remaster)" equals "generation x". */
export function norm(s) {
  const raw = String(s ?? '');
  // Some titles are all punctuation, such as "÷" or "( )": keep those as they are.
  return normWords(raw) || raw.trim().toLowerCase();
}

function normWords(raw) {
  return raw
    .replace(/[([][^)\]]*[)\]]/g, (m, at) => (at > 0 ? ' ' : m))
    .replace(/\s[-–—:]\s([^-–—:]*)$/, (m) => (EDITION.test(m) ? ' ' : m))
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '');
}

const COLUMNS = {
  code: ['barcode', 'upc', 'ean', 'isbn', 'isbn13', 'gtin', 'code'],
  title: ['album', 'album name', 'title', 'name', 'book', 'movie'],
  creator: ['artist', 'artist name', 'artist name(s)', 'author', 'creator', 'director'],
  price: ['value', 'price', 'resale value', 'sold price', 'median', 'worth'],
  tracks: ['tracks'],
};

/**
 * Build a lookup from any CSV that has a title/album column or a barcode column.
 * A raw Spotify export (one row per track per playlist) works: rows are grouped by album.
 */
export function buildReference(csvText) {
  const [head, ...rows] = parseCsv(csvText);
  if (!head) throw new Error('That file is empty.');
  const names = head.map((h) => h.trim().toLowerCase());
  const col = {};
  for (const [key, options] of Object.entries(COLUMNS)) {
    const hit = options.find((o) => names.includes(o));
    col[key] = hit ? names.indexOf(hit) : -1;
  }
  if (col.code < 0 && col.title < 0) throw new Error('No title, album or barcode column in that file.');
  const trackCol = names.findIndex((n) => n === 'spotify - id' || n === 'isrc' || n === 'track name');
  const get = (r, k) => (col[k] < 0 ? '' : (r[col[k]] ?? '').trim());

  const entries = new Map(), byCode = new Map(), byTitle = new Map(), byCreator = new Map();
  for (const r of rows) {
    const title = get(r, 'title'), creator = get(r, 'creator');
    const code = parseCode(get(r, 'code'))?.code ?? '';
    if (!title && !code) continue;
    const t = norm(title), c = norm(creator);
    const key = title ? `${c}|${t}` : code;
    let e = entries.get(key);
    if (!e) {
      e = { title, creator, tracks: 0, price: null, ids: new Set() };
      entries.set(key, e);
      if (t) byTitle.set(t, [...(byTitle.get(t) ?? []), e]);
      if (c) byCreator.set(c, [...(byCreator.get(c) ?? []), e]);
    }
    if (code) byCode.set(code, e);
    const price = parseFloat(get(r, 'price').replace(/[^\d.]/g, ''));
    if (price > 0) e.price = price;
    if (col.tracks >= 0) e.tracks += Number(get(r, 'tracks')) || 0;
    else if (trackCol >= 0) e.ids.add(r[trackCol]);
  }
  for (const e of entries.values()) { if (e.ids.size) e.tracks = e.ids.size; delete e.ids; }
  return { size: entries.size, entries: [...entries.values()], byCode, byTitle, byCreator };
}

const VARIOUS = new Set(['', 'various', 'various artists', 'soundtrack', 'original soundtrack']);

function creatorKeys(creator) {
  const whole = norm(creator);
  const parts = String(creator ?? '').split(/,|&|;|\/|\bfeat\.?|\bwith\b/i).map(norm).filter(Boolean);
  return [...new Set([whole, ...parts])];
}

/**
 * Find a product in the reference.
 * Returns {level:'exact'|'creator', title, creator, tracks, price, albums} or null.
 */
export function matchReference(ref, { code, title, creator, kind } = {}) {
  if (!ref) return null;
  const pick = (e) => ({ level: 'exact', title: e.title, creator: e.creator, tracks: e.tracks, price: e.price });
  const parsed = code && parseCode(code)?.code;
  if (parsed && ref.byCode.has(parsed)) return pick(ref.byCode.get(parsed));
  // A film or book that shares a name with an album is not that album.
  const priced = (e) => e.price != null || !['book', 'dvd', 'bluray', 'game'].includes(kind);
  const keys = creatorKeys(creator);
  const sameTitle = (ref.byTitle.get(norm(title)) ?? []).filter(priced);
  const both = sameTitle.find((e) => keys.includes(norm(e.creator)));
  if (both) return pick(both);
  if (sameTitle.length && VARIOUS.has(norm(creator)) && norm(title).includes(' ')) {
    return { ...pick(sameTitle[0]), creator: sameTitle.length > 1 ? 'Various artists' : sameTitle[0].creator,
      tracks: sameTitle.reduce((n, e) => n + e.tracks, 0) };
  }
  if (VARIOUS.has(norm(creator))) return null;
  for (const k of keys) {
    const albums = (ref.byCreator.get(k) ?? []).filter(priced);
    if (albums.length) {
      return { level: 'creator', title: '', creator: albums[0].creator, albums: albums.length,
        tracks: albums.reduce((n, e) => n + e.tracks, 0), price: null };
    }
  }
  return null;
}

// ---------- value ----------

/** eBay US, no store: books, movies and music. Check https://www.ebay.com/help/selling/fees-credits-invoices/selling-fees?id=4822 */
export const DEFAULT_SETTINGS = { feePct: 15.3, postage: 5, minNet: 5 };

export function summarise(prices) {
  const p = prices.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!p.length) return null;
  const at = (q) => {
    const i = (p.length - 1) * q, lo = Math.floor(i);
    return p[lo] + (p[Math.min(lo + 1, p.length - 1)] - p[lo]) * (i - lo);
  };
  const cents = (n) => Math.round(n * 100) / 100;
  return { count: p.length, low: cents(at(0.25)), mid: cents(at(0.5)), high: cents(at(0.75)) };
}

/** What is left from a sale where the buyer pays `total` including postage. */
export function netOf(total, s = DEFAULT_SETTINGS) {
  return Math.round((total * (1 - s.feePct / 100) - (total > 10 ? 0.4 : 0.3) - s.postage) * 100) / 100;
}

/**
 * Pick the number to judge an item by, best evidence first: a sold price you entered,
 * your CSV, sold prices, then the low end of asking prices (asking runs above selling).
 */
export function valueOf(item, settings = DEFAULT_SETTINGS) {
  const p = item.price;
  let total = null, basis = 'none';
  if (item.soldPrice > 0) { total = item.soldPrice; basis = 'yours'; }
  else if (item.match?.price > 0) { total = item.match.price; basis = 'csv'; }
  else if (p?.basis === 'sold' && p.mid > 0) { total = p.mid; basis = 'sold'; }
  else if (p?.low > 0) { total = p.low; basis = 'asking'; }
  if (total == null) return { total, basis, net: null, list: null };
  const net = netOf(total, settings);
  return { total, basis, net, list: net >= settings.minNet };
}

/** True when two scans are the same work in the same format, allowing for a missing name. */
export function sameItem(a, b) {
  if (a.code && b.code) return a.code === b.code;
  if (norm(a.title) !== norm(b.title)) return false;
  if (a.kind !== b.kind && a.kind !== 'other' && b.kind !== 'other') return false;
  const x = creatorKeys(a.creator).filter(Boolean), y = creatorKeys(b.creator).filter(Boolean);
  return !x.length || !y.length || x.some((k) => y.includes(k));
}

// ---------- links ----------

export function ebayLinks(item) {
  const words = { cd: 'CD', dvd: 'DVD', bluray: 'Blu-ray', vinyl: 'vinyl' }[item.kind];
  const q = encodeURIComponent(item.code || [item.title, item.creator, words].filter(Boolean).join(' '));
  const base = `https://www.ebay.com/sch/i.html?_nkw=${q}`;
  return { sold: `${base}&LH_Sold=1&LH_Complete=1`, active: base };
}
