import { parseCode } from '../web/core.js';
import { createEbay } from './ebay.js';
import { openLibrary, musicBrainz, discogs } from './catalog.js';

export function createLookup({ env = process.env, fetch = globalThis.fetch } = {}) {
  const ebay = env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET
    ? createEbay({ clientId: env.EBAY_CLIENT_ID, clientSecret: env.EBAY_CLIENT_SECRET, marketplace: env.EBAY_MARKETPLACE || undefined, fetch })
    : null;
  const cache = new Map();

  /** Look up a barcode, ISBN or title. One source failing never loses what the others found. */
  async function lookup(input) {
    const text = String(input ?? '').trim();
    const parsed = parseCode(text);
    const key = parsed?.code ?? text.toLowerCase();
    if (cache.has(key)) return cache.get(key);

    const warnings = [];
    const attempt = (promise) => promise.catch((e) => { warnings.push(e.message); return null; });
    const item = { code: parsed?.code ?? '', title: '', creator: '', year: null, kind: 'other', price: null, warnings };

    let disc = null;
    if (parsed?.type === 'isbn') Object.assign(item, await attempt(openLibrary(parsed.code, fetch)), { kind: 'book' });
    else if (parsed) {
      const [mb, dg] = await Promise.all([
        attempt(musicBrainz(parsed.code, fetch)),
        env.DISCOGS_TOKEN ? attempt(discogs(parsed.code, env.DISCOGS_TOKEN, fetch)) : null,
      ]);
      disc = dg;
      const { title, creator, year, kind } = mb ?? dg ?? item;
      Object.assign(item, { title, creator, year, kind });
    } else item.title = text;

    if (ebay) {
      const found = await attempt(ebay({ ...item, type: parsed?.type }));
      item.price = found?.price ?? null;
      if (!item.title && found?.listing) Object.assign(item, found.listing);
    }
    if (disc?.lowest) {
      item.discogs = { lowest: disc.lowest, forSale: disc.forSale };
      item.price ??= { count: disc.forSale, low: disc.lowest, mid: null, high: null, basis: 'asking', source: 'Discogs' };
    }
    item.found = Boolean(item.title);
    if (!warnings.length) cache.set(key, item);
    return item;
  }

  return { lookup, hasEbay: Boolean(ebay) };
}
