// Where prices come from and where the pile is kept. Three cases, same interface:
//   server: `media-scan serve`, real eBay listings, saved to data/scans.json
//   claude: a claude.ai page, Claude searches the web for prices, saved to the page's database
//   none:   neither is there; the library check and eBay links still work, saved in this browser

const KINDS = ['book', 'cd', 'dvd', 'bluray', 'vinyl', 'game', 'other'];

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
  return {
    batch: 1,
    async price([query]) {
      const res = await fetch(`api/lookup?q=${encodeURIComponent(query)}`).catch(() => null);
      if (!res?.ok) throw Object.assign(new Error('The scanner server is not answering. Check that it is still running.'), { stop: true });
      return [await res.json()];
    },
    save: put, remove: put, download: async (name, text) => saveAs(name, text),
  };
}

// ---------- a page on claude.ai ----------

const PROMPT = `You price second-hand media for someone deciding what to sell in the United States.
For each entry below (a UPC, EAN or ISBN barcode number, or a typed title), search the web to:
1. Identify the exact product. Never guess from the number: if no search result ties it to a product, set "title" to null.
2. Find what used copies go for in US dollars, postage included. Prefer recent sold prices; otherwise current asking prices.
   Only give prices you saw in search results. If you saw none, set "price" to null.

Reply with only a JSON array, one object per entry in the same order:
[{"query": "the entry as given", "title": "title without format words", "creator": "artist, author or director", "year": 1994,
  "kind": "book | cd | dvd | bluray | vinyl | game | other",
  "price": {"low": 4.5, "mid": 7, "high": 12, "basis": "sold | asking"},
  "sources": [{"title": "short page name", "url": "https://..."}]}]
"sources" are the pages the prices came from, at most 3.

Entries:
`;

const FAILED = {
  not_granted: 'Claude is not allowed to price items on this page. The library check and eBay links still work.',
  sampling_disabled: 'Claude is not available on this account. The library check and eBay links still work.',
  rate_limited: 'Claude needs a break: too many lookups for now. Keep scanning, then price the waiting ones later.',
  session_expired: 'You have been signed out of Claude. Sign in again, then price the waiting ones.',
  web_search_unavailable: 'Web search is off here, so items cannot be priced. The library check and eBay links still work.',
};

const dollars = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.round(Number(n) * 100) / 100 : null);
const text = (s, max = 200) => (typeof s === 'string' ? s.slice(0, max) : '');

/** Trust nothing in the reply's shape, and drop any price that names no page it came from. */
export function cleanAnswer(raw) {
  const sources = (Array.isArray(raw?.sources) ? raw.sources : [])
    .filter((s) => /^https:\/\//.test(s?.url)).slice(0, 3).map((s) => ({ title: text(s.title, 60), url: s.url }));
  const low = dollars(raw?.price?.low) ?? dollars(raw?.price?.mid);
  const mid = dollars(raw?.price?.mid) ?? low;
  return {
    title: text(raw?.title), creator: text(raw?.creator), year: Number.isInteger(raw?.year) ? raw.year : null,
    kind: KINDS.includes(raw?.kind) ? raw.kind : 'other', sources,
    price: low && sources.length
      ? { low, mid, high: dollars(raw.price.high) ?? mid, count: null, basis: raw.price.basis === 'sold' ? 'sold' : 'asking', source: 'Web search' }
      : null,
  };
}

async function claudePage(onItems, onProblem) {
  const [db, sample, downloads] = await Promise.all(['db', 'sample', 'downloads'].map((n) => window.claude.use(n).catch(() => null)));
  const canSearch = sample && (await sample.limits().catch(() => null))?.webSearch;
  if (!canSearch) onProblem('Claude cannot search for prices in this view. The library check and eBay links still work.');

  const store = db ? databaseStore(db, onItems, onProblem) : browserStore(onItems);
  return {
    batch: 3,
    price: canSearch ? async (queries) => {
      let answer;
      try { answer = await sample.json(PROMPT + JSON.stringify(queries), { webSearch: true }); }
      catch (e) { throw Object.assign(new Error(FAILED[e?.code] ?? 'That lookup failed. Try pricing it again.'), { stop: e?.code in FAILED }); }
      const list = Array.isArray(answer) ? answer : [answer];
      return queries.map((q, i) => cleanAnswer(list.find((a) => String(a?.query) === q) ?? (list.length === queries.length ? list[i] : null)));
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

const browserOnly = (onItems) => ({ batch: 1, price: null, ...browserStore(onItems), download: async (name, text) => saveAs(name, text) });
