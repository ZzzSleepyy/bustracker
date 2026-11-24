/* ==========================================================================
   BusTracker AI Companion — Dedicated Kokoro-82M Web Worker (Voice: Fenrir)
   - Permanently locked to Kokoro 'am_fenrir' (100% free, zero quota forever)
   - Desktop w/ WebGPU: uses WebGPU-patched Kokoro-82M ONNX (fixes ORT #29807
     ConvTranspose mosquito-buzz bug on Windows/AMD/Intel GPUs)
   - Mobile / Android / Fallback: official q8 on WASM (~88 MB, cached once)
     with lightweight am_fenrir.bin pre-cache (skips heavy warmup spike on phones)
   - Voice Optimizer: trims leading/trailing Kokoro silence for crisp gapless
     flow + gentle volume normalization for clear phone & PC speaker playback
   ========================================================================== */

const KOKORO_MODULE_URL = 'https://cdn.jsdelivr.net/npm/kokoro-js@1.2.1/dist/kokoro.web.js';
const WEBGPU_MODEL_ID = 'echo-dust/kokoro-82m';
const WASM_MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';
const LOCKED_VOICE = 'am_fenrir';
const FENRIR_VOICE_URL = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/am_fenrir.bin';

let tts = null;
let initPromise = null;
let activeDevice = 'wasm';
let forceWasm = false;
let activeGen = 0;
let queue = [];
let busy = false;

function postStatus(state, extra = {}) {
  self.postMessage({ type: 'status', state, ...extra });
}

async function detectWebGpu(isMobile) {
  if (isMobile || forceWasm) return false;
  if (!self.navigator || !self.navigator.gpu) return false;
  try {
    const adapter = await Promise.race([
      self.navigator.gpu.requestAdapter(),
      new Promise((resolve) => setTimeout(() => resolve(null), 2000)),
    ]);
    return Boolean(adapter);
  } catch (_) {
    return false;
  }
}

// Detect ORT WebGPU ConvTranspose distortion (peaks > 2.5, NaN/Inf, or square-wave buzz)
function inspectPcm(samples) {
  const len = samples ? samples.length : 0;
  if (len < 120) return { ok: false, reason: 'empty' };
  let peak = 0;
  let clipped = 0;
  let nonFinite = 0;
  for (let i = 0; i < len; i++) {
    const v = samples[i];
    if (!Number.isFinite(v)) {
      nonFinite++;
      continue;
    }
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
    if (a >= 0.995) clipped++;
  }
  if (nonFinite > 0) return { ok: false, reason: 'nan' };
  if (peak > 2.5) return { ok: false, reason: 'explode', peak };
  if (peak < 0.002) return { ok: false, reason: 'silent', peak };
  if (clipped / len > 0.08) return { ok: false, reason: 'buzz_clip', ratio: clipped / len };
  return { ok: true, peak };
}

// Trim excess leading/trailing silence + smooth fade + clear speaker volume normalization
function optimizePcm(src, sampleRate) {
  const len = src ? src.length : 0;
  if (!len) return new Float32Array(0);
  const sr = sampleRate || 24000;
  const thresh = 0.006;
  let start = 0;
  while (start < len && Math.abs(src[start]) < thresh) start++;
  let end = len - 1;
  while (end > start && Math.abs(src[end]) < thresh) end--;

  // Keep a tight 18ms lead and 40ms natural tail breath for rapid sentence transitions
  const padLead = Math.round(sr * 0.018);
  const padTail = Math.round(sr * 0.040);
  start = Math.max(0, start - padLead);
  end = Math.min(len - 1, end + padTail);
  if (end <= start) {
    start = 0;
    end = len - 1;
  }

  const outLen = end - start + 1;
  const out = new Float32Array(outLen);
  let peak = 0;
  for (let i = 0; i < outLen; i++) {
    const raw = src[start + i];
    const v = Number.isFinite(raw) ? raw : 0;
    out[i] = v;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }

  // Gently boost quiet outputs up to 0.88 peak (max 1.8x gain) so Fenrir sounds clear on phone speakers
  const gain = peak > 0.02 ? Math.min(1.8, 0.88 / peak) : 1.0;
  const fadeSamples = Math.min(Math.round(sr * 0.008), Math.floor(outLen / 4));
  for (let i = 0; i < outLen; i++) {
    let v = out[i] * gain;
    if (i < fadeSamples) {
      v *= i / fadeSamples;
    } else if (i >= outLen - fadeSamples) {
      v *= (outLen - 1 - i) / fadeSamples;
    }
    out[i] = Math.max(-0.96, Math.min(0.96, v));
  }
  return out;
}

function makeProgressTracker(maxPct) {
  const cap = maxPct || 94;
  const files = Object.create(null);
  let lastPct = -1;
  return (evt) => {
    if (!evt || typeof evt !== 'object') return;
    if ((evt.status === 'progress' || evt.status === 'done') && evt.file) {
      const prev = files[evt.file] || { loaded: 0, total: 0 };
      const total = Number(evt.total) || prev.total || 0;
      const loaded = evt.status === 'done' ? total : (Number(evt.loaded) || prev.loaded || 0);
      files[evt.file] = { loaded, total };
      let sumLoaded = 0;
      let sumTotal = 0;
      for (const k of Object.keys(files)) {
        sumLoaded += files[k].loaded;
        sumTotal += files[k].total;
      }
      if (sumTotal > 0) {
        const pct = Math.max(1, Math.min(cap, Math.round((sumLoaded / sumTotal) * cap)));
        if (pct > lastPct) {
          lastPct = pct;
          postStatus('loading', { progress: pct, message: `Loading Fenrir voice… ${pct}%` });
        }
      }
    }
  };
}

async function purgeBrokenWebGpuCache() {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open('transformers-cache');
    const keys = await cache.keys();
    for (const req of keys) {
      if (req.url.includes('Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx')) {
        cache.delete(req).catch(() => {});
      }
    }
  } catch (_) {}
}

// Pre-cache am_fenrir.bin (522 KB) in kokoro-voices cache without triggering a heavy inference spike on mobile
async function precacheFenrirVoiceBin() {
  try {
    if (typeof caches === 'undefined') return;
    const cache = await caches.open('kokoro-voices');
    const existing = await cache.match(FENRIR_VOICE_URL);
    if (existing) return;
    const res = await fetch(FENRIR_VOICE_URL);
    if (res.ok) {
      await cache.put(FENRIR_VOICE_URL, res.clone());
    }
  } catch (_) {}
}

async function warmupWebGpu(engine) {
  postStatus('loading', { progress: 96, message: 'Warming up Fenrir voice…' });
  const test = await engine.generate('Ready.', { voice: LOCKED_VOICE, speed: 1.0 });
  const src = test && test.audio ? test.audio : new Float32Array(0);
  return inspectPcm(src);
}

async function ensureLoaded(isMobile) {
  if (tts) return tts;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    purgeBrokenWebGpuCache();
    postStatus('loading', { progress: 2, message: 'Loading Fenrir voice…' });
    const [mod] = await Promise.all([
      import(KOKORO_MODULE_URL),
      precacheFenrirVoiceBin(),
    ]);
    const KokoroTTS = mod.KokoroTTS;
    if (!KokoroTTS) throw new Error('KokoroTTS export not found.');

    const useWebGpu = await detectWebGpu(Boolean(isMobile));

    if (useWebGpu) {
      try {
        const loaded = await KokoroTTS.from_pretrained(WEBGPU_MODEL_ID, {
          dtype: 'fp32',
          device: 'webgpu',
          progress_callback: makeProgressTracker(94),
        });
        const check = await warmupWebGpu(loaded);
        if (check.ok) {
          tts = loaded;
          activeDevice = 'webgpu';
          postStatus('ready', { progress: 100, device: 'webgpu', message: 'Fenrir ready' });
          return tts;
        }
        forceWasm = true;
        postStatus('loading', { progress: 10, message: 'Switching Fenrir to clean CPU…' });
      } catch (_) {
        forceWasm = true;
        postStatus('loading', { progress: 10, message: 'Switching Fenrir to CPU…' });
      }
    }

    const loadedWasm = await KokoroTTS.from_pretrained(WASM_MODEL_ID, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: makeProgressTracker(92),
    });
    // Warm up ONNX WASM JIT arenas + espeak-ng inside the preloader so first live speech has zero cold-JIT lag
    postStatus('loading', { progress: 96, message: 'Warming up Fenrir voice…' });
    await loadedWasm.generate('Hi.', { voice: LOCKED_VOICE, speed: 1.06 });
    tts = loadedWasm;
    activeDevice = 'wasm';
    postStatus('ready', { progress: 100, device: 'wasm', message: 'Fenrir ready' });
    return tts;
  })().catch((err) => {
    initPromise = null;
    postStatus('error', { progress: 100, message: String(err?.message || err || 'Fenrir load failed') });
    throw err;
  });

  return initPromise;
}

async function synthesizeClean(job) {
  let engine = await ensureLoaded(job.isMobile);
  if (job.gen < activeGen) return null;

  let raw;
  try {
    raw = await engine.generate(job.text, {
      voice: LOCKED_VOICE,
      speed: job.speed || 1.0,
    });
  } catch (inferErr) {
    if (activeDevice === 'webgpu') {
      forceWasm = true;
      tts = null;
      initPromise = null;
      postStatus('loading', { progress: 10, message: 'Switching Fenrir to CPU…' });
      engine = await ensureLoaded(true);
      if (job.gen < activeGen) return null;
      raw = await engine.generate(job.text, {
        voice: LOCKED_VOICE,
        speed: job.speed || 1.0,
      });
    } else {
      throw inferErr;
    }
  }

  let src = raw && raw.audio ? raw.audio : new Float32Array(0);
  const check = inspectPcm(src);

  if (!check.ok && activeDevice === 'webgpu') {
    forceWasm = true;
    tts = null;
    initPromise = null;
    postStatus('loading', { progress: 10, message: 'Switching Fenrir to clean CPU…' });
    engine = await ensureLoaded(true);
    if (job.gen < activeGen) return null;
    raw = await engine.generate(job.text, {
      voice: LOCKED_VOICE,
      speed: job.speed || 1.0,
    });
    src = raw && raw.audio ? raw.audio : new Float32Array(0);
  }

  const sampleRate = (raw && raw.sampling_rate) || 24000;
  const pcm = optimizePcm(src, sampleRate);
  return { pcm, sampleRate };
}

async function drainQueue() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length > 0) {
      const job = queue.shift();
      if (!job) continue;
      if (job.gen < activeGen) {
        self.postMessage({ type: 'cancelled', id: job.id, gen: job.gen });
        continue;
      }
      try {
        const t0 = Date.now();
        const result = await synthesizeClean(job);
        if (!result || !result.pcm.length || job.gen < activeGen) {
          self.postMessage({ type: 'cancelled', id: job.id, gen: job.gen });
          continue;
        }
        self.postMessage(
          {
            type: 'audio',
            id: job.id,
            gen: job.gen,
            pcm: result.pcm.buffer,
            sampleRate: result.sampleRate,
            elapsedMs: Date.now() - t0,
            device: activeDevice,
          },
          [result.pcm.buffer]
        );
      } catch (err) {
        self.postMessage({
          type: 'error',
          id: job.id,
          gen: job.gen,
          error: String(err?.message || err || 'Synthesis failed'),
        });
      }
    }
  } finally {
    busy = false;
  }
}

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'init') {
    ensureLoaded(Boolean(msg.isMobile)).catch(() => {});
    return;
  }

  if (msg.type === 'cancel') {
    const nextGen = Number(msg.gen) || 0;
    if (nextGen > activeGen) activeGen = nextGen;
    const kept = [];
    for (const job of queue) {
      if (job.gen < activeGen) {
        self.postMessage({ type: 'cancelled', id: job.id, gen: job.gen });
      } else {
        kept.push(job);
      }
    }
    queue = kept;
    return;
  }

  if (msg.type === 'speak') {
    const gen = Number(msg.gen) || 0;
    if (gen < activeGen) {
      self.postMessage({ type: 'cancelled', id: msg.id, gen });
      return;
    }
    queue.push({
      id: msg.id,
      gen,
      text: String(msg.text || '').trim(),
      speed: Math.min(1.5, Math.max(0.7, Number(msg.speed) || 1.0)),
      isMobile: Boolean(msg.isMobile),
    });
    drainQueue();
  }
});
