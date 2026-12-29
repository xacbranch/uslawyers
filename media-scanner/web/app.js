import {
  DEFAULT_SETTINGS, buildReference, ebayLinks, matchReference, norm, parseCode, toCsv, valueOf,
} from './core.js';
import { startCamera } from './camera.js';
import { connect } from './backend.js';

const $ = (id) => document.getElementById(id);
const usd = (n) => (n < 100 ? `$${n.toFixed(2)}` : `$${Math.round(n)}`);
const KIND = { book: 'Book', cd: 'CD', dvd: 'DVD', bluray: 'Blu-ray', vinyl: 'Vinyl', game: 'Game' };

const items = new Map(); // id -> stored item
const rows = new Map(); // id -> <li>
const unsaved = new Set(); // ids whose latest change storage has not confirmed
let reference = null, backend = null, camera = null, lastId = null;

// ---------- small conveniences kept in this browser ----------

const local = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } },
};
const settings = { ...DEFAULT_SETTINGS, sound: true, ...local.get('settings', {}) };

function notice(text) { $('notice').textContent = text ?? ''; $('notice').hidden = !text; }

let toastTimer;
function toast(text, undo) {
  $('toast').firstElementChild.textContent = text;
  const button = $('toast').lastElementChild;
  button.hidden = !undo;
  button.onclick = () => { $('toast').hidden = true; undo?.(); };
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, undo ? 8000 : 3000);
}

// ---------- items ----------

const withMatch = (item) => ({ ...item, match: matchReference(reference, item) });
const inLibrary = (m) => m?.level === 'exact';

async function save(item) {
  items.set(item.id, item);
  unsaved.add(item.id);
  draw();
  if (!backend) return; // boot() saves it once storage is connected
  try {
    await backend.save(item, [...items.values()]);
    if (items.get(item.id) === item || items.get(item.id)?.status === 'pricing') unsaved.delete(item.id);
  } catch {
    notice('This change could not be saved. It will be lost if you close the page.');
  }
}

async function remove(ids) {
  const gone = ids.map((id) => items.get(id)).filter(Boolean);
  for (const item of gone) { items.delete(item.id); unsaved.delete(item.id); }
  draw();
  toast(gone.length === 1 ? `Removed ${gone[0].title || gone[0].code}` : `Removed ${gone.length} items`, () => gone.forEach(save));
  try { await backend.remove(gone.map((i) => i.id), [...items.values()]); }
  catch { notice('That could not be removed from storage. It may come back when you reload.'); }
}

/** Add a scanned code or typed text. Returns the item it became. */
function add(text) {
  const code = parseCode(text)?.code ?? '';
  const title = code ? '' : text.trim();
  const known = [...items.values()].find((i) => (code ? i.code === code : norm(i.query) === norm(title)));
  lastId = known?.id ?? code ?? null;
  if (known) {
    toast(`Already in the pile: ${known.title || known.code}`);
    draw();
    return known;
  }
  const item = { id: code || `t-${Date.now().toString(36)}`, code, query: code || title, title, creator: '', kind: 'other', status: 'waiting', at: Date.now() };
  lastId = item.id;
  save(item);
  enqueue([item.id]);
  return item;
}

// ---------- pricing queue: scanning never waits for a price ----------

const queue = [];
let running = 0, failure = '';

function enqueue(ids) {
  if (!backend?.price) return;
  for (const id of ids) if (!queue.includes(id)) queue.push(id);
  pump();
}

async function pump() {
  while (queue.length && running < 2 && backend.price) {
    const batch = queue.splice(0, backend.batch).map((id) => items.get(id)).filter(Boolean);
    if (!batch.length) continue;
    running++;
    for (const item of batch) items.set(item.id, { ...item, status: 'pricing' });
    draw();
    try {
      const found = await backend.price(batch.map((i) => i.query));
      batch.forEach((item, i) => finish(item.id, found[i]));
      if (failure && $('notice').textContent === failure) notice('');
    } catch (e) {
      batch.forEach((item) => finish(item.id, null));
      if (e.stop) queue.length = 0;
      notice(failure = e.message);
    } finally {
      running--;
    }
  }
  draw();
}

function finish(id, found) {
  const item = items.get(id);
  if (!item) return; // removed while it was being priced
  if (!found) return void save({ ...item, status: 'waiting' });
  const { title, creator, year, kind, price, sources = [], warnings = [] } = found;
  save({
    ...item, title: title || item.title, creator: creator || '', year: year ?? null, kind: kind || 'other',
    price: price ?? null, sources, warnings, status: title || price ? 'done' : 'missing',
  });
}

// ---------- drawing ----------

function describe(item) {
  const value = valueOf(item, settings);
  const p = item.price;
  if (item.status === 'pricing') return { value, tag: 'Pricing', cls: 'words', why: 'Looking it up now.' };
  if (value.total == null) {
    const why = item.status === 'missing' ? 'Nothing found for this barcode. On older paperbacks the outside barcode is only a price code: type the ISBN from inside the cover.'
      : item.status === 'waiting' ? 'Not priced yet.' : 'Found the title, but no price.';
    return { value, tag: item.status === 'waiting' ? 'Waiting' : item.status === 'missing' ? 'Not found' : 'No price', cls: 'words', why };
  }
  const from = {
    yours: 'the sold price you entered', csv: 'the value in your CSV',
    sold: 'recent sold prices', asking: 'the low end of asking prices',
  }[value.basis];
  const keep = value.net > 0 ? `You would keep about ${usd(value.net)}` : 'You would lose money posting it';
  return {
    value, tag: usd(value.total), cls: value.list ? 'list' : 'skip',
    why: `${value.list ? 'Worth listing.' : 'Not worth listing.'} ${keep}, going by ${from}.`,
    basis: p?.low > 0 ? `${p.source}: ${p.basis === 'sold' ? 'sold for' : 'asking'} ${usd(p.low)}${p.high > p.low ? ` to ${usd(p.high)}` : ''}${p.count ? `, ${p.count} ${p.count === 1 ? 'listing' : 'listings'}` : ''}, postage included.` : '',
  };
}

function libraryText(m) {
  if (!m) return '';
  const tracks = m.tracks ? `, ${m.tracks} ${m.tracks === 1 ? 'track' : 'tracks'}` : '';
  if (m.level === 'exact') return `In your library${tracks}`;
  return `You have ${m.albums} other ${m.albums === 1 ? 'title' : 'titles'} by ${m.creator}`;
}

const headline = (item) => item.title || item.code || item.query;
const subline = (item) => [item.creator, KIND[item.kind], item.year, item.title && item.code].filter(Boolean).join(' · ');

function setTag(el, view) {
  el.className = `tag ${view.cls}`;
  el.textContent = view.tag;
}

function rowFor(id) {
  let li = rows.get(id);
  if (li) return li;
  li = $('row').content.firstElementChild.cloneNode(true);
  li.querySelector('.sold').addEventListener('change', (e) => save({ ...items.get(id), soldPrice: Number(e.target.value) || null }));
  li.querySelector('.again').addEventListener('click', () => enqueue([id]));
  li.querySelector('.remove').addEventListener('click', () => remove([id]));
  rows.set(id, li);
  return li;
}

function drawRow(li, item) {
  const view = describe(item);
  const q = (s) => li.querySelector(s);
  setTag(q('.tag'), view);
  q('.what strong').textContent = headline(item);
  q('.what small').textContent = subline(item);
  q('.what em').textContent = libraryText(item.match);
  q('.what em').hidden = !item.match;
  q('.why').textContent = view.why;
  q('.basis').textContent = [view.basis, ...(item.warnings ?? []).map((w) => `${w}.`)].filter(Boolean).join(' ');
  q('.sources').replaceChildren(...(item.sources ?? []).filter((s) => /^https:\/\//.test(s.url)).map((s) => {
    const a = document.createElement('a');
    Object.assign(a, { href: s.url, target: '_blank', rel: 'noopener', textContent: s.title || new URL(s.url).hostname });
    return a;
  }));
  const links = ebayLinks(item);
  q('.sold-link').href = links.sold;
  q('.active-link').href = links.active;
  q('.again').hidden = !backend?.price;
  q('.again').disabled = item.status === 'pricing';
  if (document.activeElement !== q('.sold')) q('.sold').value = item.soldPrice ?? '';
}

function draw() {
  const all = [...items.values()].map(withMatch);
  const valued = new Map(all.map((i) => [i.id, valueOf(i, settings)]));
  const worth = all.filter((i) => valued.get(i.id).list);
  $('totals').textContent = all.length
    ? `${all.length} scanned, ${worth.length} worth listing${worth.length ? `, ${usd(worth.reduce((n, i) => n + valued.get(i.id).net, 0))} to keep` : ''}`
    : 'Nothing scanned yet';

  const show = { all: () => true, list: (i) => valued.get(i.id).list, library: (i) => inLibrary(i.match), none: (i) => valued.get(i.id).total == null }[$('filter').value];
  const order = $('sort').value === 'value' ? (a, b) => (valued.get(b.id).total ?? -1) - (valued.get(a.id).total ?? -1) || b.at - a.at : (a, b) => b.at - a.at;
  const visible = all.filter(show).sort(order);

  const keep = new Set(visible.map((i) => i.id));
  for (const [id, li] of rows) if (!keep.has(id)) { li.remove(); if (!items.has(id)) rows.delete(id); }
  visible.forEach((item, at) => {
    const li = rowFor(item.id);
    drawRow(li, item);
    if ($('items').children[at] !== li) $('items').insertBefore(li, $('items').children[at] ?? null);
  });
  $('empty').hidden = all.length > 0;

  const waiting = all.filter((i) => i.status === 'waiting' && !queue.includes(i.id));
  $('price-waiting').hidden = !backend?.price || !waiting.length;
  $('price-waiting').textContent = `Price ${waiting.length} waiting`;
  $('price-waiting').onclick = () => enqueue(waiting.map((i) => i.id));

  const last = all.find((i) => i.id === lastId);
  $('last').hidden = !last;
  if (last) {
    setTag($('last-tag'), describe(last));
    $('last-title').textContent = headline(last);
    $('last-note').textContent = libraryText(last.match) || subline(last);
  }
}

// ---------- camera ----------

const CAMERA_HELP = {
  NotFoundError: 'No camera found on this device. You can still type a number below.',
  NotReadableError: 'Another app is using the camera. Close it, then start again.',
  decoder: 'The barcode reader did not load. Check your connection, then start again.',
};

async function start() {
  $('start').disabled = true;
  $('camera-note').textContent = 'Opening the camera…';
  try {
    camera = await startCamera($('video'), {
      sound: () => settings.sound,
      onCode(code) {
        if (!parseCode(code)) return false;
        $('view').classList.add('hit');
        setTimeout(() => $('view').classList.remove('hit'), 350);
        add(code);
        return true;
      },
      onEnd: stop,
    });
    $('view').classList.add('on');
    $('torch').hidden = !camera.torch;
    $('camera-note').textContent = 'Camera is off.';
  } catch (e) {
    $('camera-note').textContent = CAMERA_HELP[e.name] ?? (window.claude
      ? 'The live camera is blocked here. If you just tapped Allow, tap Start again. Inside the Claude app it cannot open at all: open this page in Safari or Chrome.'
      : window.isSecureContext ? 'The camera is blocked. Allow it for this site in your browser settings, then start again.'
        : 'Phones only allow the live camera on an https address. Open the https link that the server printed.');
  } finally {
    $('start').disabled = false;
  }
}

function stop() {
  camera?.stop();
  camera = null;
  $('view').classList.remove('on');
  $('torch').setAttribute('aria-pressed', 'false');
}

// ---------- library ----------

function useLibrary(text, name) {
  reference = buildReference(text);
  $('library-note').textContent = `Checking against ${reference.size.toLocaleString()} titles from ${name}.`;
  draw();
}

async function loadLibrary() {
  const own = local.get('library', null);
  if (own) return useLibrary(own.text, own.name);
  const res = await fetch('library.csv').catch(() => null);
  if (res?.ok) useLibrary(await res.text(), 'your library');
}

// ---------- controls ----------

$('start').onclick = start;
$('stop').onclick = stop;
$('torch').onclick = async () => {
  const on = $('torch').getAttribute('aria-pressed') !== 'true';
  if (await camera?.torch?.(on)) $('torch').setAttribute('aria-pressed', String(on));
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });

$('typed').onsubmit = (e) => {
  e.preventDefault();
  const text = $('q').value.trim();
  if (!text) return;
  if (/^[\d\s-]{8,}[\dXx]?$/.test(text) && !parseCode(text)) return toast('That number has a digit wrong. Check it against the cover.');
  add(text);
  $('q').value = '';
};
$('filter').onchange = draw;
$('sort').onchange = draw;

for (const key of ['feePct', 'postage', 'minNet']) {
  $(key).value = settings[key];
  $(key).oninput = (e) => {
    const n = e.target.valueAsNumber;
    if (!Number.isFinite(n) || n < 0) return;
    settings[key] = n;
    local.set('settings', settings);
    draw();
  };
}
$('sound').checked = settings.sound;
$('sound').onchange = (e) => { settings.sound = e.target.checked; local.set('settings', settings); };

$('library-file').onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    useLibrary(text, file.name);
    local.set('library', { text, name: file.name });
  } catch (err) { toast(err.message); }
  e.target.value = '';
};
$('clear').onclick = () => { if (items.size) remove([...items.keys()]); };
$('export').onclick = async () => {
  const table = [['Title', 'Creator', 'Type', 'Year', 'Barcode', 'Value', 'Basis', 'Net after fees', 'Worth listing', 'In library', 'Scanned']];
  for (const i of [...items.values()].map(withMatch).sort((a, b) => a.at - b.at)) {
    const v = valueOf(i, settings);
    table.push([headline(i), i.creator, KIND[i.kind] ?? '', i.year ?? '', i.code, v.total ?? '', v.basis, v.net ?? '', v.list == null ? '' : v.list ? 'yes' : 'no', inLibrary(i.match) ? 'yes' : '', new Date(i.at).toLocaleString('sv')]);
  }
  try { await backend.download('shelf-scan.csv', toCsv(table)); }
  catch { toast('The export was not saved.'); }
};

// ---------- boot ----------

async function boot(state) {
  if (state?.q) $('q').value = state.q;
  draw();
  loadLibrary().catch((e) => { $('library-note').textContent = `The library could not be read: ${e.message}`; });
  backend = await connect({
    onItems(stored) {
      const ids = new Set(stored.map((i) => i.id));
      const ours = (id) => unsaved.has(id) || items.get(id)?.status === 'pricing';
      for (const id of items.keys()) if (!ids.has(id) && !ours(id)) items.delete(id);
      for (const item of stored) if (!ours(item.id)) items.set(item.id, item);
      draw();
    },
    onProblem: notice,
  });
  // Anything added while the page was still connecting.
  for (const id of [...unsaved]) { save(items.get(id)); enqueue([id]); }
  draw();
}

window.claude?.hot?.snapshot(() => ({ q: $('q').value }));
if (window.claude?.hot?.ready) window.claude.hot.ready(boot);
else boot(window.claude?.hot?.data ?? {});
