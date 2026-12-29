#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReference, ebayLinks, matchReference, toCsv, valueOf } from '../web/core.js';
import { createLookup } from '../src/lookup.js';
import { createReader } from '../src/read.js';
import { lanAddresses, serve } from '../src/server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = path.join(root, 'data');
const libraryFile = path.join(dataDir, 'library.csv');
mkdirSync(dataDir, { recursive: true });
if (existsSync(path.join(root, '.env'))) process.loadEnvFile(path.join(root, '.env'));

const HELP = `media-scan <barcode, ISBN or title>   price one item
media-scan batch <file>               price a list, one code or title per line; prints CSV
media-scan import <file.csv>          load your reference list (Spotify export, or any CSV with titles or barcodes)
media-scan serve [--http]             run the phone scanner; --http is for a tunnel on this computer`;

const [command, ...args] = process.argv.slice(2);
const usd = (n) => (n == null ? '-' : `$${n.toFixed(2)}`);

function openLibraryFile() {
  return existsSync(libraryFile) ? buildReference(readFileSync(libraryFile, 'utf8')) : null;
}

async function price(input, lookup, ref) {
  const item = await lookup(input);
  item.match = matchReference(ref, item);
  return { item, value: valueOf(item) };
}

function warnNoKeys(hasEbay) {
  if (!hasEbay) console.error('No eBay keys in .env, so no eBay prices. See README.md.');
}

if (!command || command === 'help' || command === '--help') console.log(HELP);
else if (command === 'import') {
  if (!args[0]) { console.error(HELP); process.exit(1); }
  const ref = buildReference(readFileSync(args[0], 'utf8'));
  const codes = new Map([...ref.byCode].map(([code, entry]) => [entry, code]));
  writeFileSync(libraryFile, toCsv([['Artist', 'Album', 'Tracks', 'Value', 'Barcode'],
    ...ref.entries.map((e) => [e.creator, e.title, e.tracks || '', e.price ?? '', codes.get(e) ?? ''])], { safe: false }));
  console.log(`Loaded ${ref.size} titles into data/library.csv`);
} else if (command === 'serve') {
  const { lookup, hasEbay } = createLookup();
  warnNoKeys(hasEbay);
  const plainHttp = args.includes('--http');
  const port = Number(process.env.PORT) || 8443;
  await serve({ port, plainHttp, lookup, read: createReader(), hasEbay, webDir: path.join(root, 'web'), dataDir });
  if (plainHttp) console.log(`Scanner on http://localhost:${port}`);
  else {
    console.log('On your phone, on the same Wi-Fi, open:');
    for (const ip of lanAddresses()) console.log(`  https://${ip}:${port}`);
    console.log('The first visit warns about the certificate, because this computer made it. Choose to continue.');
  }
} else if (command === 'batch') {
  const { lookup, hasEbay } = createLookup();
  warnNoKeys(hasEbay);
  const ref = openLibraryFile();
  const out = [['Input', 'Title', 'Creator', 'Type', 'Value', 'Basis', 'Net after fees', 'Worth listing', 'In library']];
  for (const line of readFileSync(args[0], 'utf8').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
    const { item, value } = await price(line, lookup, ref);
    out.push([line, item.title, item.creator, item.kind, value.total ?? '', value.basis, value.net ?? '', value.list == null ? '' : value.list ? 'yes' : 'no', item.match?.level === 'exact' ? 'yes' : '']);
  }
  process.stdout.write(toCsv(out));
} else {
  const { lookup, hasEbay } = createLookup();
  warnNoKeys(hasEbay);
  const { item, value } = await price([command, ...args].join(' '), lookup, openLibraryFile());
  console.log(item.found ? [item.title, item.creator, item.year, item.kind].filter(Boolean).join(' · ') : 'Not found');
  if (item.price) console.log(`${item.price.source} asking, with postage: ${usd(item.price.low)} low, ${usd(item.price.mid)} middle, ${usd(item.price.high)} high (${item.price.count} listings)`);
  if (item.discogs && item.price?.source !== 'Discogs') console.log(`Discogs from ${usd(item.discogs.lowest)} (${item.discogs.forSale} for sale)`);
  if (value.net != null) console.log(`You would keep about ${usd(value.net)}: ${value.list ? 'worth listing' : 'not worth listing'}`);
  if (item.match) console.log(item.match.level === 'exact' ? `In your library: ${item.match.title} (${item.match.tracks} tracks)` : `In your library: ${item.match.albums} other titles by ${item.match.creator}`);
  console.log(`Sold prices: ${ebayLinks(item).sold}`);
  for (const w of item.warnings) console.error(`Note: ${w}`);
}
