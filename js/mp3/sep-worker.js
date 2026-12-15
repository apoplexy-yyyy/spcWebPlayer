// Source separation in a worker (module). Loads ONNX Runtime Web from the CDN, downloads the chosen model once
// (kept in Cache Storage), and splits a stereo 44.1 kHz song into stems.
//   in : { type:'separate', job, modelId, left, right, cpuOnly, pageGpu, pageAdapter }   { type:'cancel', job }
//   out: { type:'status', job, phase:'download'|'init'|'run', loaded, total, done, count, backend }
//        { type:'result', job, modelId, stems:{ name:{ left, right } }, backend, sec }   { type:'error', job, message }
// helpers load with this worker's own ?v= so a new version never mixes with cached old files
const V = new URL(import.meta.url).search;
const ready = Promise.all([import('./sep-models.js' + V), import('./sep-dsp.js' + V)]);

const ORT_VERSION = '1.31.1';
const ORT_BASE = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
const CACHE = 'sep-models-v1';
const SR = 44100;

let ort = null;
let session = null, sessionId = '', sessionBackend = '';
let gpuNote = ''; // why WebGPU is not used (shown next to "CPU")
let cancelled = new Set();
let queue = Promise.resolve();

const post = (msg, transfer) => self.postMessage(msg, transfer || []);

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'cancel') { cancelled.add(m.job); return; }
  if (m.type === 'separate') {
    queue = queue.then(() => ready).then(() => separate(m)).catch((err) => post({ type: 'error', job: m.job, message: String(err && err.message || err) }));
  }
};

class Cancelled extends Error {}
function checkCancel(job) { if (cancelled.has(job)) throw new Cancelled(); }

async function loadOrt() {
  if (ort) return ort;
  ort = await import(ORT_BASE + 'ort.webgpu.min.mjs');
  ort.env.wasm.wasmPaths = ORT_BASE;
  ort.env.logLevel = 'error';
  return ort;
}

// Model bytes: from the cache, else downloaded (with progress) and cached
async function modelBytes(model, job) {
  let cache = null;
  try { cache = await caches.open(CACHE); } catch (e) { /* no Cache Storage (e.g. private mode) */ }
  if (cache) {
    const hit = await cache.match(model.url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
  }
  const res = await fetch(model.url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get('Content-Length')) || model.bytes;
  const reader = res.body.getReader();
  const buf = new Uint8Array(Math.max(total, 1));
  let loaded = 0, chunks = null, lastPost = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (cancelled.has(job)) { reader.cancel(); throw new Cancelled(); }
    if (!chunks && loaded + value.length <= buf.length) buf.set(value, loaded);
    else { if (!chunks) chunks = [buf.subarray(0, loaded)]; chunks.push(value); }
    loaded += value.length;
    const now = Date.now();
    if (now - lastPost > 150) { lastPost = now; post({ type: 'status', job, phase: 'download', loaded, total }); }
  }
  let bytes = buf.subarray(0, loaded);
  if (chunks) {
    bytes = new Uint8Array(loaded);
    let o = 0;
    for (const c of chunks) { bytes.set(c, o); o += c.length; }
  }
  if (cache) {
    try { await cache.put(model.url, new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } })); } catch (e) { /* quota */ }
  }
  return bytes;
}

async function getSession(model, job, cpuOnly, pageGpu, pageAdapter) {
  const want = model.id + (cpuOnly ? ':cpu' : '');
  if (session && sessionId === want) return session;
  if (session) { try { await session.release(); } catch (e) { /* ignore */ } session = null; sessionId = ''; }
  await loadOrt();
  const bytes = await modelBytes(model, job);
  checkCancel(job);
  post({ type: 'status', job, phase: 'init' });
  let useGpu = model.backends.includes('webgpu') && !cpuOnly;
  if (useGpu) {
    if (!(self.navigator && navigator.gpu)) { gpuNote = pageGpu ? 'no-webgpu-worker' : 'no-webgpu'; useGpu = false; }
    else {
      // the fast GPU first (a laptop's NVIDIA/AMD chip rather than the built-in Intel one), else whatever there is
      const tryAdapter = async (o) => { try { return await navigator.gpu.requestAdapter(o); } catch (e) { return null; } };
      const fast = await tryAdapter({ powerPreference: 'high-performance' });
      const adapter = fast || await tryAdapter();
      if (!adapter) { gpuNote = pageAdapter === true ? 'no-adapter-worker' : 'no-adapter'; useGpu = false; }
      else if (ort.env.webgpu) ort.env.webgpu.powerPreference = fast ? 'high-performance' : undefined;
    }
  } else if (cpuOnly) gpuNote = 'cpu-param';
  const backends = model.backends.filter((b) => b !== 'webgpu' || useGpu);
  let lastErr = null;
  for (const b of backends) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: [b], graphOptimizationLevel: 'all' });
      sessionId = want;
      sessionBackend = b;
      if (b === 'webgpu') gpuNote = '';
      return session;
    } catch (e) {
      lastErr = e;
      if (b === 'webgpu') gpuNote = 'error: ' + ((e && e.message) || e);
    }
  }
  throw lastErr || new Error('no backend');
}

async function separate(m) {
  const { job, modelId } = m;
  const t0 = Date.now();
  try {
    checkCancel(job);
    const model = self.SEP_MODELS.find((x) => x.id === modelId);
    if (!model) throw new Error('unknown model ' + modelId);
    await getSession(model, job, !!m.cpuOnly, !!m.pageGpu, m.pageAdapter);
    checkCancel(job);
    const run = model.kind === 'mdx' ? runMdx : runDemucs;
    let stems;
    try {
      stems = await run(model, m.left, m.right, job);
    } catch (e) {
      if (e instanceof Cancelled || sessionBackend !== 'webgpu' || !model.backends.includes('wasm')) throw e;
      // WebGPU failed while running: finish this song on the CPU; the next song tries WebGPU again
      gpuNote = 'error: ' + ((e && e.message) || e);
      try { await session.release(); } catch (e2) { /* ignore */ }
      session = await ort.InferenceSession.create(await modelBytes(model, job), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
      sessionBackend = 'wasm';
      sessionId = '';
      try {
        stems = await run(model, m.left, m.right, job);
      } finally {
        try { await session.release(); } catch (e2) { /* ignore */ }
        session = null;
      }
    }
    const transfer = [];
    for (const k in stems) transfer.push(stems[k].left.buffer, stems[k].right.buffer);
    post({ type: 'result', job, modelId, stems, backend: sessionBackend, gpuNote, sec: (Date.now() - t0) / 1000 }, transfer);
  } catch (e) {
    if (e instanceof Cancelled) post({ type: 'cancelled', job });
    else post({ type: 'error', job, message: (e && e.message) || String(e) });
  } finally {
    cancelled.delete(job);
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0)); // let 'cancel' messages in

// ---------- HTDemucs ----------
const D_LEN = 343980, D_NFFT = 4096, D_HOP = 1024, D_BINS = 2048, D_FRAMES = 336;

// demucs `_spec`: pad, centre-padded STFT (normalized), drop the Nyquist bin and the 2 edge frames on each side
function demucsSpec(l, r) {
  const { reflectPad, stft } = self.SepDSP;
  const pad = (D_HOP / 2) * 3, le = Math.ceil(D_LEN / D_HOP);
  const padR = pad + le * D_HOP - D_LEN;
  const out = new Float32Array(4 * D_BINS * D_FRAMES);
  const plane = D_BINS * D_FRAMES, scale = 1 / Math.sqrt(D_NFFT);
  [l, r].forEach((x, c) => {
    const xp = reflectPad(reflectPad(x, pad, padR), D_NFFT / 2, D_NFFT / 2);
    stft(xp, D_NFFT, D_HOP, 2, D_FRAMES, D_BINS, scale, out, (2 * c) * plane, (2 * c + 1) * plane, D_FRAMES);
  });
  return out;
}

// demucs `_ispec` for source s of the frequency output [1, S, 4, 2048, 336]
function demucsISpec(xs, s) {
  const { istft } = self.SepDSP;
  const plane = D_BINS * D_FRAMES, base = s * 4 * plane;
  const pad = (D_HOP / 2) * 3, off = D_NFFT / 2 + pad;
  return [0, 1].map((c) => {
    const y = istft(xs, base + 2 * c * plane, base + (2 * c + 1) * plane, D_FRAMES, D_BINS, 2, D_FRAMES, D_FRAMES + 4, D_NFFT, D_HOP, Math.sqrt(D_NFFT));
    return y.subarray(off, off + D_LEN);
  });
}

async function runDemucs(model, left, right, job) {
  const n = left.length, S = model.order.length;
  const stride = Math.floor(D_LEN * 0.75);
  const starts = [];
  for (let s = 0; s < n; s += stride) { starts.push(s); if (s + D_LEN >= n) break; }
  // triangular weights, as demucs' apply_model
  const weight = new Float32Array(D_LEN);
  for (let i = 0; i < D_LEN; i++) weight[i] = Math.min(i + 1, D_LEN - i);
  const outL = model.order.map(() => new Float32Array(n));
  const outR = model.order.map(() => new Float32Array(n));
  const wsum = new Float32Array(n);
  post({ type: 'status', job, phase: 'run', done: 0, count: starts.length, backend: sessionBackend, gpuNote });
  for (let k = 0; k < starts.length; k++) {
    await tick();
    checkCancel(job);
    const st = starts[k], len = Math.min(D_LEN, n - st);
    const segL = new Float32Array(D_LEN), segR = new Float32Array(D_LEN);
    segL.set(left.subarray(st, st + len)); segR.set(right.subarray(st, st + len));
    const mix = new Float32Array(2 * D_LEN);
    mix.set(segL, 0); mix.set(segR, D_LEN);
    const feeds = { [session.inputNames[0]]: new ort.Tensor('float32', mix, [1, 2, D_LEN]) };
    if (session.inputNames.length > 1) feeds[session.inputNames[1]] = new ort.Tensor('float32', demucsSpec(segL, segR), [1, 4, D_BINS, D_FRAMES]);
    const res = await session.run(feeds);
    let xt = null, xs = null;
    for (const name of session.outputNames) {
      const t = res[name];
      if (t.dims.length === 4 && t.dims[2] === 2) xt = t.data;
      else if (t.dims.length === 5 && t.dims[2] === 4) xs = t.data;
    }
    if (!xt) throw new Error('unexpected model output');
    for (let s = 0; s < S; s++) {
      const fr = xs ? demucsISpec(xs, s) : null;
      const tl = s * 2 * D_LEN, tr = tl + D_LEN;
      const oL = outL[s], oR = outR[s];
      for (let i = 0; i < len; i++) {
        const w = weight[i];
        oL[st + i] += (xt[tl + i] + (fr ? fr[0][i] : 0)) * w;
        oR[st + i] += (xt[tr + i] + (fr ? fr[1][i] : 0)) * w;
      }
    }
    for (let i = 0; i < len; i++) wsum[st + i] += weight[i];
    for (const name of session.outputNames) if (res[name].dispose) res[name].dispose();
    post({ type: 'status', job, phase: 'run', done: k + 1, count: starts.length, backend: sessionBackend, gpuNote });
  }
  const stems = {};
  model.order.forEach((name, s) => {
    const oL = outL[s], oR = outR[s];
    for (let i = 0; i < n; i++) if (wsum[i] > 0) { oL[i] /= wsum[i]; oR[i] /= wsum[i]; }
    stems[name] = { left: oL, right: oR };
  });
  return stems;
}

// ---------- MDX-Net (UVR) ----------
async function runMdx(model, left, right, job) {
  const { reflectPad, stft, istft } = self.SepDSP;
  const nfft = model.nfft, hop = 1024, dimF = model.dimF, dimT = 256;
  const chunk = hop * (dimT - 1), trim = nfft / 2, gen = chunk - 2 * trim;
  const n = left.length;
  const pad = gen - (n % gen);
  const total = trim + n + pad + trim;
  const mixL = new Float32Array(total), mixR = new Float32Array(total);
  mixL.set(left, trim); mixR.set(right, trim);
  const outL = new Float32Array(n + pad), outR = new Float32Array(n + pad);
  const plane = dimF * dimT;
  const count = (n + pad) / gen;
  post({ type: 'status', job, phase: 'run', done: 0, count, backend: sessionBackend, gpuNote });
  for (let k = 0, i = 0; i < n + pad; i += gen, k++) {
    await tick();
    checkCancel(job);
    const spec = new Float32Array(4 * plane);
    [mixL, mixR].forEach((x, c) => {
      const xp = reflectPad(x.subarray(i, i + chunk), nfft / 2, nfft / 2);
      stft(xp, nfft, hop, 0, dimT, dimF, 1, spec, (2 * c) * plane, (2 * c + 1) * plane, dimT);
    });
    const res = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', spec, [1, 4, dimF, dimT]) });
    const pred = res[session.outputNames[0]].data;
    [outL, outR].forEach((o, c) => {
      const y = istft(pred, (2 * c) * plane, (2 * c + 1) * plane, dimT, dimF, 0, dimT, dimT, nfft, hop, 1);
      // centre padding (nfft/2) + the chunk's own trim
      o.set(y.subarray(nfft / 2 + trim, nfft / 2 + trim + gen), i);
    });
    if (res[session.outputNames[0]].dispose) res[session.outputNames[0]].dispose();
    post({ type: 'status', job, phase: 'run', done: k + 1, count, backend: sessionBackend, gpuNote });
  }
  const pL = new Float32Array(n), pR = new Float32Array(n), sL = new Float32Array(n), sR = new Float32Array(n);
  const comp = model.compensate;
  for (let i = 0; i < n; i++) {
    pL[i] = outL[i] * comp; pR[i] = outR[i] * comp;
    sL[i] = left[i] - pL[i]; sR[i] = right[i] - pR[i];
  }
  const secondary = model.primary === 'vocals' ? 'instrumental' : 'vocals';
  return { [model.primary]: { left: pL, right: pR }, [secondary]: { left: sL, right: sR } };
}
