// The live view. It watches for the picture to hold still on something new, then hands that
// view over to be read. Nothing is sent while the camera is moving or looking at the same thing.

const TICK = 120; // ms between looks
const STILL_TICKS = 3; // about a third of a second held still
const SAME = 1.15; // two looks that differ by less than this show the same thing (see compare)
const REACH = 3; // how far a hand may wander on one view, in grid squares, each 1/48 of it
const BLANK = 2.5; // less edge detail than this is a wall, a table or a lens cap
const MAX_PIXELS = 1_100_000; // small enough that Claude reads it unresized, so its boxes line up
const W = 48, H = 48;
const FINE = 4; // looks are taken this much finer, then averaged, so fine print does not flicker

/**
 * Open the rear camera. onView(canvas) gets each new view worth reading.
 * canRead() says whether there is room for another one.
 */
export async function startCamera(video, { onView, onEnd, canRead, sound }) {
  // Must be made during the tap, or iPhones keep it silent.
  const audio = window.AudioContext ? new AudioContext() : null;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  }).catch((e) => { audio?.close(); throw e; });
  const [track] = stream.getVideoTracks();

  let timer = 0;
  const stop = () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    if (audio && audio.state !== 'closed') audio.close();
  };
  try {
    video.srcObject = stream;
    await video.play();
  } catch (e) { stop(); throw e; }
  track.addEventListener('ended', onEnd);

  const small = Object.assign(document.createElement('canvas'), { width: W * FINE, height: H * FINE });
  const ctx = small.getContext('2d', { willReadFrequently: true });
  let previous = null, lastRead = null, still = 0;

  function look() {
    if (!video.videoWidth) return;
    ctx.drawImage(video, ...visibleArea(video), 0, 0, small.width, small.height);
    const now = brightness(ctx.getImageData(0, 0, small.width, small.height).data);
    const step = previous && compare(now, previous);
    still = step && step.left < SAME && step.moved <= 1 ? still + 1 : 0;
    previous = now;
    if (still < STILL_TICKS || detail(now) < BLANK || !canRead()) return;
    if (!lastRead || compare(now, lastRead).left > SAME) take(now);
  }

  function take(now) {
    lastRead = now;
    still = 0;
    const [x, y, w, h] = visibleArea(video);
    const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
    const view = Object.assign(document.createElement('canvas'), { width: Math.round(w * scale), height: Math.round(h * scale) });
    view.getContext('2d').drawImage(video, x, y, w, h, 0, 0, view.width, view.height);
    if (sound()) beep(audio);
    onView(view);
  }

  timer = setInterval(look, TICK);
  const canLight = track.getCapabilities?.().torch;
  return {
    stop,
    /** Read whatever is in view as soon as it is still, even if it was read before. */
    again() { lastRead = null; },
    torch: canLight ? (on) => track.applyConstraints({ advanced: [{ torch: on }] }).then(() => true, () => false) : null,
  };
}

/** The part of the camera picture that the page shows: only what you can see gets read. */
function visibleArea(video) {
  const { videoWidth: vw, videoHeight: vh, clientWidth: cw, clientHeight: ch } = video;
  const scale = Math.max(cw / vw, ch / vh);
  const w = Math.min(vw, cw / scale), h = Math.min(vh, ch / scale);
  return [(vw - w) / 2, (vh - h) / 2, w, h];
}

/** The picture as a W x H grid of brightness, 0 to 255. */
export function brightness(rgba) {
  const out = new Float32Array(W * H), wide = W * FINE;
  for (let i = 0; i < rgba.length / 4; i++) {
    const cell = Math.floor(i / wide / FINE) * W + Math.floor((i % wide) / FINE);
    out[cell] += 0.3 * rgba[i * 4] + 0.59 * rgba[i * 4 + 1] + 0.11 * rgba[i * 4 + 2];
  }
  return out.map((sum) => sum / FINE ** 2);
}

/** Even out light and contrast, so auto exposure settling does not look like a new picture. */
function level(grid) {
  const mean = grid.reduce((n, v) => n + v, 0) / grid.length;
  const spread = Math.sqrt(grid.reduce((n, v) => n + (v - mean) ** 2, 0) / grid.length) || 1;
  return grid.map((v) => (v - mean) / spread);
}

/**
 * Line two looks up as well as a small shift allows. `moved` is that shift in grid squares and
 * `left` is the difference that remains. It is divided by the detail because the same small
 * shake changes a shelf of spines far more than it changes one plain cover.
 */
export function compare(now, before) {
  const a = level(now), b = level(before);
  const gap = (dx, dy) => {
    let sum = 0;
    for (let y = Math.max(0, -dy); y < H - Math.max(0, dy); y++) for (let x = Math.max(0, -dx); x < W - Math.max(0, dx); x++) {
      sum += Math.abs(a[y * W + x] - b[(y + dy) * W + x + dx]);
    }
    return sum / ((W - Math.abs(dx)) * (H - Math.abs(dy)));
  };
  let least = gap(0, 0), moved = 0;
  for (let dy = -REACH; dy <= REACH; dy++) for (let dx = -REACH; dx <= REACH; dx++) {
    const g = gap(dx, dy);
    if (g < least * 0.97) { least = g; moved = Math.max(Math.abs(dx), Math.abs(dy)); }
  }
  return { left: least / (detail(a) || 1), moved };
}

/** Average step in brightness from one grid square to the next. */
export function detail(a) {
  let sum = 0;
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x;
    sum += Math.abs(a[i] - a[i + 1]) + Math.abs(a[i] - a[i + W]);
  }
  return sum / (2 * (W - 1) * (H - 1));
}

function beep(audio) {
  if (!audio) return;
  audio.resume?.();
  const tone = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
  tone.frequency.value = 1320;
  gain.gain.setValueAtTime(0.1, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
  tone.connect(gain).connect(audio.destination);
  tone.start(t);
  tone.stop(t + 0.11);
}

/** Cut one item out of a view as a small picture for the list, about 4 KB. */
export function cutOut(view, box) {
  if (!box) return null;
  const w = box.right - box.left, h = box.bottom - box.top;
  const scale = Math.min(1, 150 / Math.max(w, h));
  const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) });
  canvas.getContext('2d').drawImage(view, box.left, box.top, w, h, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.7);
}
