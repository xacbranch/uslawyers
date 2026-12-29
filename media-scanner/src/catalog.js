// Free title lookups: Open Library for books, MusicBrainz for CDs and records, Discogs if you have a token.
const AGENT = { 'User-Agent': 'media-scanner/0.1' };

async function getJson(fetch, url, headers = {}) {
  const res = await fetch(url, { headers: { ...AGENT, ...headers }, signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
  return res.json();
}

const year = (s) => Number(String(s ?? '').match(/\d{4}/)?.[0]) || null;

export async function openLibrary(isbn, fetch = globalThis.fetch) {
  const url = `https://openlibrary.org/search.json?isbn=${isbn}&fields=title,author_name,first_publish_year&limit=1`;
  const doc = (await getJson(fetch, url)).docs?.[0];
  return doc ? { title: doc.title, creator: (doc.author_name ?? []).slice(0, 2).join(', '), year: doc.first_publish_year ?? null, kind: 'book' } : null;
}

function mediaKind(format = '') {
  if (/vinyl|\blp\b/i.test(format)) return 'vinyl';
  if (/blu-?ray/i.test(format)) return 'bluray';
  if (/dvd/i.test(format)) return 'dvd';
  if (/cd/i.test(format)) return 'cd';
  return 'other';
}

export async function musicBrainz(code, fetch = globalThis.fetch) {
  // Labels are entered with or without the leading zero.
  const query = encodeURIComponent(`barcode:(${code} OR 0${code})`);
  const r = (await getJson(fetch, `https://musicbrainz.org/ws/2/release?query=${query}&fmt=json&limit=1`)).releases?.[0];
  if (!r) return null;
  const creator = (r['artist-credit'] ?? []).map((a) => a.name + (a.joinphrase ?? '')).join('');
  return { title: r.title, creator, year: year(r.date), kind: mediaKind(r.media?.[0]?.format) };
}

const DISCOGS_FORMAT = { cd: 'CD', vinyl: 'Vinyl' };

/** Finds a release by barcode, or by title, artist and format. */
export async function discogs({ code, title, creator, kind }, token, fetch = globalThis.fetch) {
  const auth = { Authorization: `Discogs token=${token}` };
  const search = new URLSearchParams({ type: 'release', per_page: '1', ...(code ? { barcode: code } : { release_title: title, artist: creator, format: DISCOGS_FORMAT[kind] }) });
  const r = (await getJson(fetch, `https://api.discogs.com/database/search?${search}`, auth)).results?.[0];
  if (!r) return null;
  const [artist, ...rest] = r.title.split(' - ');
  const stats = await getJson(fetch, `https://api.discogs.com/marketplace/stats/${r.id}?curr_abbr=USD`, auth);
  return {
    title: rest.join(' - ') || artist,
    creator: rest.length ? artist.replace(/\s\(\d+\)$/, '') : '',
    year: year(r.year),
    kind: mediaKind((r.format ?? []).join(' ')),
    lowest: stats.lowest_price?.value ?? null,
    forSale: stats.num_for_sale ?? 0,
  };
}
