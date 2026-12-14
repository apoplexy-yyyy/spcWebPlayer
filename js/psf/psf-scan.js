// PSF song scanner: emulates a song ahead of playback, collecting
//  - seek snapshots (taken by PSFEmu every 10 s)
//  - the loop point (from the key-on event sequence)
//  - per-voice pitch/volume frames for the piano roll
//  - the base pitch of each instrument sample
// Also holds PSFRollData, the piano-roll store used on the page.
(function (global) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const { PSFEmu, SAMPLE_RATE } = isNode ? require('./psf.js') : global.PSF;
  const { VOICES } = isNode ? require('./spu.js') : global.PSFSPU;
  const Timbre = isNode ? require('../timbre.js') : global.Timbre;

  const MAX_SEC = 600;          // give up after 10 minutes of emulated audio (snapshots are ~2.5 MB each)
  const FRAME = 441;            // samples per piano-roll frame (10 ms)
  const VB = 6;                 // bytes per voice: pitchLo, pitchHi, addrLo, addrHi, level, flags
  const FRAME_BYTES = VOICES * VB;
  const CHECK_EVERY = 10 * SAMPLE_RATE;
  const MIN_PERIOD = 2 * SAMPLE_RATE;   // shortest loop accepted
  const MIN_CONFIRM = 30 * SAMPLE_RATE; // repetition must be confirmed for this long
  const SILENCE_END = 5 * SAMPLE_RATE;  // silence this long = song ended
  const TOLERANCE = 1000;       // ~23 ms: jitter allowed in the gap between two notes (drivers drift by a 60 Hz frame)
  const SLIP_MAX = 4410;        // 0.1 s: a few gaps may be off by up to this much (allowed about 1 in 64 notes)

  const VOICE_SPREAD = 0.25 * SAMPLE_RATE; // per-voice loops this close count as the same period
  const VOICE_AGREE = 0.6;      // voices holding this share of the notes must agree on it

  const FLAG_NOISE = 1, FLAG_KON = 2;

  // Finds a loop in a key-on sequence (times t, keys k) as heard up to `now`.
  // Returns { start, end } (one period, ending where the repetition was first heard) or null.
  function findLoop(t, k, now) {
    const n = t.length;
    if (n < 16) return null;
    for (let p = 1; p <= n >> 1; p++) {
      if (k[n - 1] !== k[n - 1 - p]) continue;
      const period = t[n - 1] - t[n - 1 - p];
      if (period < MIN_PERIOD) continue;
      // Compare the gaps between consecutive key-ons rather than the whole period:
      // the tempo drifts by a frame now and then, so the loop length itself varies.
      // A note now and then may also be a few frames late (e.g. 30 ms) while the rest matches:
      // let a few of those through as long as the notes themselves are the same.
      let i = n - 1, slips = 0;
      while (i - p - 1 >= 0 && k[i] === k[i - p]) {
        const d = Math.abs((t[i] - t[i - 1]) - (t[i - p] - t[i - p - 1]));
        if (d > TOLERANCE) {
          if (d > SLIP_MAX || ++slips > 1 + ((n - i) >> 6)) break;
        }
        i--;
      }
      const s = i + 1; // every event from s onwards repeats the event p earlier
      if (n - s < p) continue;
      if (now - t[s] < Math.max(MIN_CONFIRM, period)) continue;
      return { start: t[s - p], end: t[s] };
    }
    return null;
  }
  const FILTERS = [[0, 0], [60, 0], [115, -52], [98, -55], [122, -60]];

  // ---------- ADPCM sample analysis ----------
  // Decodes a sample from SPU RAM. Returns the PCM and the index where the loop starts (-1 = one-shot).
  function decodeSample(ram, start) {
    const out = [];
    let a = start & 0x7fff0, old = 0, older = 0, loopIndex = -1;
    for (let blk = 0; blk < 4096; blk++) {
      const hdr = ram[a], flags = ram[a + 1];
      let shift = hdr & 0xf; if (shift > 12) shift = 9;
      let filter = (hdr >> 4) & 7; if (filter > 4) filter = 4;
      const f0 = FILTERS[filter][0], f1 = FILTERS[filter][1];
      if (flags & 4) loopIndex = out.length;
      for (let i = 0; i < 28; i++) {
        const byte = ram[a + 2 + (i >> 1)];
        const nib = (i & 1) ? (byte >> 4) : (byte & 0xf);
        let s = ((nib << 28) >> 16) >> shift;
        s += (old * f0 + older * f1 + 32) >> 6;
        s = s < -32768 ? -32768 : s > 32767 ? 32767 : s;
        out.push(s);
        older = old; old = s;
      }
      if (flags & 1) {
        if (!(flags & 2)) loopIndex = -1; // end without repeat
        break;
      }
      a = (a + 16) & 0x7ffff;
    }
    return { pcm: Float32Array.from(out), loopIndex };
  }

  // YIN pitch detection. Returns period in samples or 0 if unpitched.
  function detectPeriod(x, W, maxLag) {
    const d = new Float32Array(maxLag + 1);
    for (let tau = 1; tau <= maxLag; tau++) {
      let sum = 0;
      for (let j = 0; j < W; j++) { const v = x[j] - x[j + tau]; sum += v * v; }
      d[tau] = sum;
    }
    const cm = new Float32Array(maxLag + 1);
    cm[0] = 1;
    let run = 0;
    for (let tau = 1; tau <= maxLag; tau++) {
      run += d[tau];
      cm[tau] = run > 0 ? (d[tau] * tau) / run : 1;
    }
    const minLag = 8;
    let best = -1;
    for (let tau = minLag; tau <= maxLag; tau++) {
      if (cm[tau] < 0.15) {
        while (tau + 1 <= maxLag && cm[tau + 1] < cm[tau]) tau++;
        best = tau;
        break;
      }
    }
    if (best < 0) {
      let m = Infinity;
      for (let tau = minLag; tau <= maxLag; tau++) if (cm[tau] < m) { m = cm[tau]; best = tau; }
      if (m > 0.35) return 0;
    }
    if (best > 1 && best < maxLag) {
      const a = cm[best - 1], b = cm[best], c = cm[best + 1];
      const den = a - 2 * b + c;
      if (den !== 0) return best + (0.5 * (a - c)) / den;
    }
    return best;
  }

  // Base frequency (Hz) of a sample played at pitch 0x1000 (44.1 kHz), or 0 if unpitched.
  function analyzeSample(ram, start) {
    const { pcm, loopIndex } = decodeSample(ram, start);
    const MAXLAG = 2048, WIN = 1024;
    let buf, W, maxLag;
    if (loopIndex >= 0 && pcm.length - loopIndex >= 28) {
      // looped: the loop region repeats forever, so build a long periodic buffer
      const seg = pcm.subarray(loopIndex);
      maxLag = Math.min(MAXLAG, Math.max(seg.length, 64));
      W = WIN;
      buf = new Float32Array(W + maxLag + 1);
      for (let i = 0; i < buf.length; i++) buf[i] = seg[i % seg.length];
    } else {
      // one-shot: skip the quiet lead-in, analyse what follows
      let off = 0, peak = 0;
      for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
      while (off < pcm.length && Math.abs(pcm[off]) < peak * 0.1) off++;
      off = Math.min(pcm.length, off + 64);
      const avail = pcm.length - off;
      W = Math.min(WIN, Math.floor(avail / 2));
      maxLag = Math.min(MAXLAG, avail - W - 1);
      if (W < 128 || maxLag < 32) return 0;
      buf = pcm.subarray(off);
    }
    let energy = 0;
    for (let i = 0; i < W; i++) energy += buf[i] * buf[i];
    if (energy / W < 400) return 0;
    const period = detectPeriod(buf, W, maxLag);
    return period > 0 ? SAMPLE_RATE / period : 0;
  }

  // Pitch and timbre features of the sample at `start`
  function analyzeInstrument(ram, start) {
    const baseHz = analyzeSample(ram, start);
    const { pcm, loopIndex } = decodeSample(ram, start);
    return { baseHz, feat: Timbre ? Timbre.features(pcm, loopIndex, baseHz, SAMPLE_RATE) : null };
  }

  // ---------- piano-roll store ----------
  class PSFRollData {
    constructor() {
      this.data = new Uint8Array(FRAME_BYTES * 6000);
      this.count = 0;
      this.base = {};      // sample address (>>3) -> base Hz at pitch 0x1000 (0 = unpitched)
      this.feat = {};      // sample address (>>3) -> timbre features (for grouping into instruments)
      this.version = 0;
      this.srcStats = new Map(); // src -> { first frame, frames sounding }
      this.env = new Map();      // src -> Map(envelope setting -> key-ons)
      this.used = 0;       // bitmask of voices that ever sound
      this.hist = new Float64Array(128); // note histogram, to keep stray outliers out of the range
    }

    append(roll) {
      for (const s of roll.samples) { this.base[s.addr] = s.baseHz; if (s.feat) this.feat[s.addr] = s.feat; }
      for (const [src, key, n] of roll.env || []) {
        let m = this.env.get(src);
        if (!m) this.env.set(src, m = new Map());
        m.set(key, (m.get(key) || 0) + n);
      }
      const need = (roll.start + roll.count) * FRAME_BYTES;
      if (need > this.data.length) {
        const bigger = new Uint8Array(Math.max(need, this.data.length * 2));
        bigger.set(this.data);
        this.data = bigger;
      }
      this.data.set(roll.data, roll.start * FRAME_BYTES);
      const from = roll.start;
      this.count = roll.start + roll.count;
      for (let f = from; f < this.count; f++) {
        for (let v = 0; v < VOICES; v++) {
          if (!this.level(f, v)) continue;
          this.used |= 1 << v;
          const m = this.midi(f, v);
          this.noteSrc(this.srcn(f, v), f, m);
          if (m === null) continue;
          this.hist[Math.round(m)]++;
        }
      }
      this.version++;
      this.rangeCache = null;
    }

    // instruments (sample sources) in order of first appearance; very short ones are left out
    noteSrc(src, f, m) {
      let s = this.srcStats.get(src);
      if (s) s.frames++; else this.srcStats.set(src, s = { first: f, frames: 1, hist: null });
      if (m !== null) (s.hist || (s.hist = new Float64Array(128)))[Math.round(m)]++;
    }
    // pitch range of one instrument (for its own lane), or null if it has no pitched notes
    srcRange(src) {
      const s = this.srcStats.get(src);
      if (!s || !s.hist) return null;
      if (s.range && s.rangeVer === this.version) return s.range;
      const h = s.hist;
      let total = 0;
      for (let m = 0; m < 128; m++) total += h[m];
      const cut = total * 0.01;
      let a = 0, b = 127, acc = 0;
      while (a < 127 && acc + h[a] <= cut) acc += h[a++];
      acc = 0;
      while (b > a && acc + h[b] <= cut) acc += h[b--];
      let lo = a - 1, hi = b + 1;
      if (hi - lo < 12) { const c = (hi + lo) / 2; lo = Math.floor(c - 6); hi = lo + 12; }
      s.range = { lo: Math.max(0, lo), hi: Math.min(127, hi) };
      s.rangeVer = this.version;
      return s.range;
    }
    instruments(minFrames = 10) {
      if (this.instCache && this.instCache.version === this.version) return this.instCache.list;
      const list = [...this.srcStats].filter(([, s]) => s.frames >= minFrames)
        .sort((a, b) => a[1].first - b[1].first).map(([src]) => src);
      this.instCache = { version: this.version, list };
      return list;
    }

    level(f, v) { return this.data[f * FRAME_BYTES + v * VB + 4]; }
    flags(f, v) { return this.data[f * FRAME_BYTES + v * VB + 5]; }
    srcn(f, v) { const o = f * FRAME_BYTES + v * VB; return this.data[o + 2] | (this.data[o + 3] << 8); }
    midi(f, v) {
      const o = f * FRAME_BYTES + v * VB, d = this.data;
      if (d[o + 5] & FLAG_NOISE) return null;
      const base = this.base[d[o + 2] | (d[o + 3] << 8)];
      const pitch = d[o] | (d[o + 1] << 8);
      if (!base || !pitch) return null;
      const m = 69 + 12 * Math.log2((base * pitch) / 4096 / 440);
      return m < 0 || m > 127 ? null : m;
    }

    range() {
      if (this.rangeCache) return this.rangeCache;
      const h = this.hist;
      let total = 0;
      for (let m = 0; m < 128; m++) total += h[m];
      if (!total) return { lo: 48, hi: 84 };
      const cut = total * 0.005;
      let a = 0, b = 127, acc = 0;
      while (a < 127 && acc + h[a] <= cut) acc += h[a++];
      acc = 0;
      while (b > a && acc + h[b] <= cut) acc += h[b--];
      let lo = a - 2, hi = b + 2;
      if (hi - lo < 24) { const c = (hi + lo) / 2; lo = Math.floor(c - 12); hi = lo + 24; }
      this.rangeCache = { lo: Math.max(0, lo), hi: Math.min(127, hi) };
      return this.rangeCache;
    }
  }

  // ---------- scanner ----------
  class PSFScanner {
    constructor(image) {
      this.emu = new PSFEmu(image);
      this.times = [];
      this.keys = [];
      this.lastSound = -1;
      this.nextCheck = CHECK_EVERY;
      this.result = null;
      this.konMask = 0;
      this.frameData = new Uint8Array(FRAME_BYTES * 6000);
      this.frameCount = 0;
      this.framesSent = 0;
      this.samples = {};      // addr -> base Hz
      this.newSamples = [];
      this.envDelta = new Map(); // 'src:envelope' -> key-ons since the last takeRoll
      this.hook();
    }

    hook() {
      this.emu.spu.onKeyOn = (voice, start, t) => {
        const addr = start >> 3;
        const vv = this.emu.spu.v[voice];
        this.noteEnv(addr, vv.adsr1 * 65536 + vv.adsr2);
        this.times.push(t);
        this.keys.push(voice * 0x10000 + addr);
        this.konMask |= 1 << voice;
        if (!(addr in this.samples)) {
          const { baseHz, feat } = analyzeInstrument(this.emu.spu.ram, start);
          this.samples[addr] = baseHz;
          this.newSamples.push({ addr, baseHz, feat });
        }
      };
    }

    // Count which envelope setting a sample is started with (games usually fix it per instrument)
    noteEnv(src, key) {
      const k = src + ':' + key;
      this.envDelta.set(k, (this.envDelta.get(k) || 0) + 1);
    }

    takeEnv() {
      const out = [];
      for (const [k, n] of this.envDelta) { const [src, key] = k.split(':').map(Number); out.push([src, key, n]); }
      this.envDelta.clear();
      return out;
    }

    get position() { return this.emu.samplesPlayed; }

    recordFrame() {
      if ((this.frameCount + 1) * FRAME_BYTES > this.frameData.length) {
        const bigger = new Uint8Array(this.frameData.length * 2);
        bigger.set(this.frameData);
        this.frameData = bigger;
      }
      const spu = this.emu.spu, out = this.frameData;
      let p = this.frameCount * FRAME_BYTES;
      for (let i = 0; i < VOICES; i++) {
        const v = spu.v[i];
        const vol = Math.max(Math.abs(v.curL), Math.abs(v.curR)) >> 1;
        const level = v.phase ? Math.min(255, (v.env * vol) / 4194304 | 0) : 0;
        const pitch = v.pitch, addr = v.src; // the instrument it is playing (start may already point to the next note)
        out[p++] = pitch & 0xff;
        out[p++] = pitch >> 8;
        out[p++] = addr & 0xff;
        out[p++] = addr >> 8;
        out[p++] = level;
        out[p++] = ((spu.non >> i) & 1 ? FLAG_NOISE : 0) | ((this.konMask >> i) & 1 ? FLAG_KON : 0);
      }
      this.konMask = 0;
      this.frameCount++;
    }

    // Emulates up to `samples` more. Returns the result object once finished, else null.
    step(samples) {
      if (this.result) return this.result;
      const emu = this.emu;
      const end = emu.samplesPlayed + samples;
      while (emu.samplesPlayed < end) {
        emu.renderFloat(null, null, FRAME);
        this.recordFrame();
        const voices = emu.spu.v;
        for (let i = 0; i < VOICES; i++) {
          if (voices[i].env > 16) { this.lastSound = emu.samplesPlayed; break; }
        }
        const pos = emu.samplesPlayed;
        if (this.lastSound >= 0 && pos - this.lastSound > SILENCE_END) {
          return this.finish({ type: 'end', end: this.lastSound });
        }
        if (pos >= this.nextCheck) {
          this.nextCheck += CHECK_EVERY;
          const loop = this.detectLoop();
          if (loop) return this.finish(loop);
        }
        if (pos >= MAX_SEC * SAMPLE_RATE) return this.finish(this.detectLoopByVoice() || { type: 'none', scanned: pos });
      }
      return null;
    }

    finish(result) {
      this.emu.spu.onKeyOn = null;
      this.result = result;
      return result;
    }

    detectLoop() {
      const r = findLoop(this.times, this.keys, this.emu.samplesPlayed);
      return r && { type: 'loop', loopStart: r.start, loopEnd: r.end };
    }

    // Fallback once the scan gives up: some songs loop each voice on its own, and one voice's
    // loop is a little longer than the rest (985 Evil Hormone: 2 voices loop every 54.95 s, the rest
    // every 54.85 s), so the song as a whole never repeats exactly. Find each voice's own loop and
    // accept the period that voices with most of the notes agree on.
    detectLoopByVoice() {
      const t = this.times, k = this.keys, now = this.emu.samplesPlayed;
      const per = new Map();
      for (let i = 0; i < t.length; i++) {
        const v = k[i] >>> 16;
        let e = per.get(v);
        if (!e) per.set(v, e = { t: [], k: [] });
        e.t.push(t[i]); e.k.push(k[i]);
      }
      const found = [];
      for (const e of per.values()) {
        const r = findLoop(e.t, e.k, now);
        if (r) found.push({ w: e.t.length, period: r.end - r.start, start: r.start });
      }
      let best = null;
      for (const c of found) {
        const group = found.filter((x) => Math.abs(x.period - c.period) <= VOICE_SPREAD);
        const w = group.reduce((a, x) => a + x.w, 0);
        if (!best || w > best.w || (w === best.w && c.period > best.period)) best = { w, period: c.period, group };
      }
      if (!best || best.w < VOICE_AGREE * t.length) return null;
      // a few voices vary now and then and only settle late: take the values most of the notes agree on
      const median = (key) => {
        const g = best.group.slice().sort((a, b) => a[key] - b[key]);
        let acc = 0;
        for (const x of g) if ((acc += x.w) * 2 >= best.w) return x[key];
        return g[g.length - 1][key];
      };
      const start = median('start'), period = median('period');
      return { type: 'loop', loopStart: start, loopEnd: start + period, approx: true };
    }

    snapshotsFrom(from) {
      const out = [];
      const snaps = this.emu.snaps;
      for (let i = from; i < snaps.length; i++) if (snaps[i]) out.push({ k: i, state: snaps[i] });
      return out;
    }

    takeRoll() {
      const start = this.framesSent;
      const data = this.frameData.slice(start * FRAME_BYTES, this.frameCount * FRAME_BYTES);
      this.framesSent = this.frameCount;
      const samples = this.newSamples;
      this.newSamples = [];
      return { start, count: this.frameCount - start, data, samples, env: this.takeEnv() };
    }
  }

  const api = { PSFScanner, PSFRollData, analyzeSample, FRAME, FRAME_BYTES, FLAG_NOISE, FLAG_KON, FRAME_SEC: FRAME / SAMPLE_RATE };
  if (isNode) module.exports = api;
  else global.PSFScan = api;
})(typeof window !== 'undefined' ? window : globalThis);
