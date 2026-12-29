// eBay Browse API client. It returns live listings (asking prices). Sold prices sit behind
// the Marketplace Insights API, which eBay only opens to approved partners.
import { norm, summarise } from '../web/core.js';

const HOST = 'https://api.ebay.com';
const SCOPE = 'https://api.ebay.com/oauth/api_scope';
// Like new, used/very good/good/acceptable. New copies would inflate the price of a shelf find.
const USED = '2750|3000|4000|5000|6000';
// CDs, vinyl, DVDs and Blu-ray, books, video games.
const CATEGORY = { book: '261186', cd: '176984', vinyl: '176985', dvd: '617', bluray: '617', game: '139973' };
// Listings name the author or artist, but hardly ever the director or studio.
const NAMES_CREATOR = new Set(['book', 'cd', 'vinyl', 'other']);
const LOT = /\b(lots?|bundle|wholesale|job ?lot|you pick|u pick|pick (your|and)|choose)\b/i;
const ENOUGH = 3;

export function createEbay({ clientId, clientSecret, marketplace = 'EBAY_US', fetch = globalThis.fetch, now = Date.now }) {
  let token = null;

  async function getToken() {
    if (token && token.until > now()) return token.value;
    const res = await fetch(`${HOST}/identity/v1/oauth2/token`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPE }).toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      throw new Error(res.status === 401 ? 'eBay rejected the keys in .env' : `eBay sign-in failed (${res.status})`);
    }
    const body = await res.json();
    token = { value: body.access_token, until: now() + (body.expires_in - 120) * 1000 };
    return token.value;
  }

  async function search(params) {
    const url = new URL(`${HOST}/buy/browse/v1/item_summary/search`);
    url.search = new URLSearchParams({
      limit: '50',
      filter: `buyingOptions:{FIXED_PRICE},conditionIds:{${USED}},itemLocationCountry:US`,
      ...params,
    }).toString();
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${await getToken()}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(res.status === 429 ? 'eBay daily call limit reached' : `eBay search failed (${res.status})`);
    return ((await res.json()).itemSummaries ?? []).filter((i) => !LOT.test(i.title));
  }

  /** Price a barcode, falling back to a keyword search on the title when few listings carry it. */
  return async function priceOnEbay({ code, type, title, creator, kind }) {
    const attempts = [];
    // eBay documents the gtin parameter for UPCs only; other codes go in as keywords.
    if (type === 'upc') attempts.push({ gtin: code });
    if (code) attempts.push({ q: code });
    if (title) {
      const category = CATEGORY[kind];
      const by = NAMES_CREATOR.has(kind) ? creator : '';
      attempts.push({ q: [title, by].filter(Boolean).join(' ').slice(0, 100), ...(category && { category_ids: category }) });
    }
    let best = [], by = '';
    for (const params of attempts) {
      const byTitle = Boolean(params.q && params.q !== code);
      const items = (await search(params)).filter((i) => !byTitle || isSameItem(i.title, { title, creator, kind }));
      if (items.length > best.length) { best = items; by = byTitle ? 'title' : 'barcode'; }
      if (best.length >= ENOUGH) break;
    }
    const stats = summarise(best.map(totalPrice));
    return {
      price: stats && { ...stats, basis: 'asking', source: 'eBay', matchedBy: by },
      listing: by === 'barcode' && best.length ? { title: typicalTitle(best.map((i) => i.title)), kind: kindOf(best) } : null,
    };
  };
}

/** Keyword search also returns near misses. Keep listings that name the whole title and someone in the credits. */
export function isSameItem(listing, { title, creator, kind }) {
  const words = new Set(norm(listing.replace(/[()[\]]/g, ' ')).split(' '));
  if (!norm(title).split(' ').every((w) => words.has(w))) return false;
  const names = NAMES_CREATOR.has(kind) ? norm(creator).split(' ').filter((w) => w.length > 2 && w !== 'and') : [];
  return !names.length || names.some((w) => words.has(w));
}

/** Item price plus the cheapest stated postage, since that is what the buyer pays. */
export function totalPrice(item) {
  const postage = (item.shippingOptions ?? []).map((o) => Number(o.shippingCost?.value)).filter(Number.isFinite);
  return Number(item.price?.value) + (postage.length ? Math.min(...postage) : 0);
}

/** The listing title that shares the most words with the others. */
export function typicalTitle(titles) {
  const sets = titles.map((t) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []));
  const score = (a) => sets.reduce((n, b) => n + [...a].filter((w) => b.has(w)).length / (new Set([...a, ...b]).size || 1), 0);
  return titles[sets.map(score).reduce((best, s, i, all) => (s > all[best] ? i : best), 0)];
}

/** The format most listings are filed under; one misfiled listing should not decide it. */
export function kindOf(items) {
  const votes = new Map();
  for (const item of items) {
    const names = (item.categories ?? []).map((c) => c.categoryName).join(' ');
    const kind = /vinyl/i.test(names) ? 'vinyl'
      : /\bcds?\b/i.test(names) ? 'cd'
      : /dvd|blu-?ray/i.test(names) ? (/blu-?ray|\b4k\b/i.test(item.title) ? 'bluray' : 'dvd')
      : /video games?/i.test(names) ? 'game'
      : /books?/i.test(names) ? 'book' : 'other';
    votes.set(kind, (votes.get(kind) ?? 0) + 1);
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'other';
}
