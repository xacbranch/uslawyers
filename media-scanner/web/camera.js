// Live view barcode reading. The same decoder runs on iPhone and Android.

let decoder;
function loadDecoder() {
  decoder ??= (async () => {
    const add = (src) => new Promise((resolve, reject) => {
      const s = document.createElement('script');
      Object.assign(s, { src, onload: resolve, onerror: reject });
      document.head.append(s);
    });
    await Promise.all([add('vendor/zxing-reader.js'), add('vendor/zxing-wasm-bytes.js')]);
    const wasmBinary = Uint8Array.from(atob(self.ZXING_WASM_B64), (c) => c.charCodeAt(0)).buffer;
    await self.ZXingWASM.prepareZXingModule({ overrides: { wasmBinary }, fireImmediately: true });
    return self.ZXingWASM.readBarcodes;
  })().catch(() => { decoder = null; throw Object.assign(new Error('decoder'), { name: 'decoder' }); });
  return decoder;
}
loadDecoder().catch(() => {}); // have it ready before the camera opens

const FORMATS = ['EAN13', 'UPCA', 'UPCE', 'EAN8'];
const FRAME_GAP = 90; // ms between reads: quick to the eye, easy on the battery
const REARM = 2500; // ms a code must be out of view before it counts as a new item

/**
 * Open the rear camera and call onCode for each barcode that comes into view.
 * onCode returns true when it took the code.
 */
export async function startCamera(video, { onCode, onEnd, sound }) {
  // Must be made during the tap, or iPhones keep it silent.
  const audio = window.AudioContext ? new AudioContext() : null;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  }).catch((e) => { audio?.close(); throw e; });
  const [track] = stream.getVideoTracks();

  let running = true;
  const stop = () => {
    running = false;
    stream.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    if (audio && audio.state !== 'closed') audio.close();
  };

  let readBarcodes;
  try {
    video.srcObject = stream;
    [readBarcodes] = await Promise.all([loadDecoder(), video.play()]);
  } catch (e) { stop(); throw e; }
  track.addEventListener('ended', () => { if (running) onEnd(); });

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const seen = new Map(); // code -> last time it was in view
  let candidate = null;

  async function read() {
    const { videoWidth: w, videoHeight: h } = video;
    if (!w) return;
    // The middle 70% of the frame, so a neighbour on the shelf is not picked up.
    const cropH = Math.round(h * 0.7), scale = Math.min(1, 1280 / w);
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(cropH * scale);
    ctx.drawImage(video, 0, (h - cropH) / 2, w, cropH, 0, 0, canvas.width, canvas.height);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const [hit] = await readBarcodes(image, { formats: FORMATS, tryHarder: true, maxNumberOfSymbols: 1 });
    if (!running) return;
    const code = hit?.isValid ? hit.text : null;
    if (!code) return;
    const now = performance.now();
    const fresh = now - (seen.get(code) ?? -Infinity) > REARM;
    if (!fresh) { seen.set(code, now); return; }
    // Two reads in a row must agree before it counts.
    if (candidate !== code) { candidate = code; return; }
    candidate = null;
    seen.set(code, now);
    if (onCode(code) && sound()) beep(audio);
  }

  (async () => {
    while (running) {
      const began = performance.now();
      await read().catch(console.error);
      await new Promise((r) => setTimeout(r, Math.max(10, FRAME_GAP - (performance.now() - began))));
    }
  })();

  const canLight = track.getCapabilities?.().torch;
  return {
    stop,
    torch: canLight ? (on) => track.applyConstraints({ advanced: [{ torch: on }] }).then(() => true, () => false) : null,
  };
}

function beep(audio) {
  if (!audio) return;
  audio.resume?.();
  const tone = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
  tone.frequency.value = 1760;
  gain.gain.setValueAtTime(0.12, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
  tone.connect(gain).connect(audio.destination);
  tone.start(t);
  tone.stop(t + 0.13);
}
