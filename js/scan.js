// Song scanner: emulates a song ahead of playback, collecting
//  - seek snapshots
//  - the loop point (from the key-on event sequence)
//  - per-channel pitch/volume frames for the piano roll
//  - the base pitch of each instrument sample
(function (global) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const { SPCEmu, SAMPLE_RATE } = isNode ? require('./spc.js') : global.SPC;
  const Timbre = isNode ? require('./timbre.js') : global.Timbre;

  const MAX_SEC = 900;          // give up after 15 minutes of emulated audio
  const FRAME = 320;            // samples per piano-roll frame (10 ms)
  const FRAME_BYTES = 40;       // 8 voices x [pitchLo, pitchHi, srcn, level, flags]
  const CHECK_EVERY = 10 * SAMPLE_RATE;
  const MIN_PERIOD = 2 * SAMPLE_RATE;   // shortest loop accepted
  const MIN_CONFIRM = 30 * SAMPLE_RATE; // repetition must be confirmed for this long
  const SILENCE_END = 5 * SAMPLE_RATE;  // silence this long = song ended
  const TOLERANCE = 480;        // 15 ms: timing jitter allowed between loop iterations
  const PART_TOLERANCE = 1600;  // 50 ms: the same when one part is compared with itself over several passes (tempo drifts)
  const PITCH_TOLERANCE = 0.04; // same note = pitch within about 0.7 semitone (vibrato, detune)

  const FLAG_NOISE = 1, FLAG_KON = 2;

  // ---------- BRR sample analysis ----------
  function decodeSample(ram, start, loop) {
    const out = [];
    let addr = start, p1 = 0, p2 = 0, looped = false;
    for (let blk = 0; blk < 4096; blk++) {
      const header = ram[addr];
      const shift = header >> 4, filter = header & 0x0C;
      for (let i = 0; i < 16; i++) {
        const byte = ram[(addr + 1 + (i >> 1)) & 0xFFFF];
        let s = (((i & 1) ? (byte & 0x0F) : (byte >> 4)) ^ 8) - 8;
        s = (s << shift) >> 1;
        if (shift >= 0x0D) s = (s >> 25) << 11;
        const q2 = p2 >> 1;
        if (filter >= 8) {
          s += p1 - q2;
          if (filter === 8) { s += q2 >> 4; s += (p1 * -3) >> 6; }
          else { s += (p1 * -13) >> 7; s += (q2 * 3) >> 4; }
        } else if (filter) { s += p1 >> 1; s += (-p1) >> 5; }
        s = s > 32767 ? 32767 : s < -32768 ? -32768 : s;
        s = ((s * 2) << 16) >> 16;
        out.push(s);
        p2 = p1; p1 = s;
      }
      if (header & 1) { looped = !!(header & 2); break; }
      addr = (addr + 9) & 0xFFFF;
    }
    let loopIndex = -1;
    const off = loop - start;
    if (looped && off >= 0 && off % 9 === 0 && (off / 9) * 16 < out.length) loopIndex = (off / 9) * 16;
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
    // parabolic interpolation
    if (best > 1 && best < maxLag) {
      const a = cm[best - 1], b = cm[best], c = cm[best + 1];
      const den = a - 2 * b + c;
      if (den !== 0) return best + (0.5 * (a - c)) / den;
    }
    return best;
  }

  // Base frequency (Hz) of a sample when played at pitch $1000, or 0 if unpitched.
  function analyzeSample(ram, dirReg, srcn) {
    const d = (dirReg * 0x100 + srcn * 4) & 0xFFFF;
    const start = ram[d] | (ram[(d + 1) & 0xFFFF] << 8);
    const loop = ram[(d + 2) & 0xFFFF] | (ram[(d + 3) & 0xFFFF] << 8);
    const { pcm, loopIndex } = decodeSample(ram, start, loop);
    const MAXLAG = 2048, WIN = 1024;
    let buf, W, maxLag;
    if (loopIndex >= 0 && pcm.length - loopIndex >= 8) {
      // looped: the loop region repeats forever, so build a long periodic buffer
      const seg = pcm.subarray(loopIndex);
      maxLag = Math.min(MAXLAG, Math.max(seg.length, 64));
      W = WIN;
      buf = new Float32Array(W + maxLag + 1);
      for (let i = 0; i < buf.length; i++) buf[i] = seg[i % seg.length];
    } else {
      // one-shot: skip the quiet lead-in, analyse what follows
      let off = 0;
      let peak = 0;
      for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
      while (off < pcm.length && Math.abs(pcm[off]) < peak * 0.1) off++;
      off = Math.min(pcm.length, off + 64);
      const avail = pcm.length - off;
      W = Math.min(WIN, Math.floor(avail / 2));
      maxLag = Math.min(MAXLAG, avail - W - 1);
      if (W < 128 || maxLag < 32) return { srcn, start, baseHz: 0 };
      buf = pcm.subarray(off);
    }
    let energy = 0;
    for (let i = 0; i < W; i++) energy += buf[i] * buf[i];
    if (energy / W < 100) return { srcn, start, baseHz: 0 };
    const period = detectPeriod(buf, W, maxLag);
    return { srcn, start, baseHz: period > 0 ? SAMPLE_RATE / period : 0 };
  }

  // Pitch and timbre features of a sample
  function analyzeInstrument(ram, dirReg, srcn) {
    const info = analyzeSample(ram, dirReg, srcn);
    const d = (dirReg * 0x100 + srcn * 4) & 0xFFFF;
    const loop = ram[(d + 2) & 0xFFFF] | (ram[(d + 3) & 0xFFFF] << 8);
    const { pcm, loopIndex } = decodeSample(ram, info.start, loop);
    info.feat = Timbre ? Timbre.features(pcm, loopIndex, info.baseHz, SAMPLE_RATE) : null;
    return info;
  }

  // ---------- scanner ----------
  class SongScanner {
    constructor(buffer) {
      this.emu = new SPCEmu(buffer);
      this.times = [];
      this.keys = [];
      this.pitchOn = [];      // pitch register at each key-on (0 = noise, which has no pitch)
      this.pitchSoon = [];    // the same within 10 ms: some drivers write the pitch after the key-on
      this.pendingPitch = []; // key-ons whose pitchSoon is not read yet
      this.lastSound = -1;
      this.nextCheck = CHECK_EVERY;
      this.result = null;
      this.konMask = 0;
      this.frameData = new Uint8Array(FRAME_BYTES * 6000);
      this.frameCount = 0;
      this.framesSent = 0;
      this.samples = {};      // srcn -> analysis
      this.newSamples = [];
      this.envDelta = new Map(); // 'srcn:envelope' -> key-ons since the last takeRoll
      this.emu.dsp.onKeyOn = (voice, srcn, t) => {
        const regs = this.emu.dsp.regs, b = voice << 4;
        // ADSR1/ADSR2, or GAIN when ADSR is off
        this.noteEnv(srcn, (regs[b | 5] & 0x80) ? regs[b | 5] * 256 + regs[b | 6] : 0x10000 + regs[b | 7]);
        this.times.push(t);
        this.keys.push((voice << 8) | srcn);
        const pitch = this.voicePitch(voice);
        this.pitchOn.push(pitch);
        this.pitchSoon.push(pitch);
        this.pendingPitch.push(this.keys.length - 1);
        this.konMask |= 1 << voice;
        if (!this.samples[srcn]) {
          const info = analyzeInstrument(this.emu.smp.ram, this.emu.dsp.regs[0x5D], srcn);
          this.samples[srcn] = info;
          this.newSamples.push(info);
        }
      };
    }

    voicePitch(voice) {
      const regs = this.emu.dsp.regs, b = voice << 4;
      return (regs[0x3D] >> voice) & 1 ? 0 : ((regs[b | 3] & 0x3F) << 8) | regs[b | 2];
    }

    // Do key-ons i and j play the same note?
    samePitch(i, j) {
      const near = (a, b) => Math.abs(a - b) <= PITCH_TOLERANCE * Math.max(a, b);
      return near(this.pitchOn[i], this.pitchOn[j]) || near(this.pitchSoon[i], this.pitchSoon[j]);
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
      const dsp = this.emu.dsp, regs = dsp.regs, out = this.frameData;
      const non = regs[0x3D];
      let p = this.frameCount * FRAME_BYTES;
      for (let v = 0; v < 8; v++) {
        const b = v << 4;
        const vl = (regs[b] << 24) >> 24, vr = (regs[b | 1] << 24) >> 24;
        const vol = Math.max(Math.abs(vl), Math.abs(vr));
        const level = Math.min(255, (dsp.voices[v].env * vol) >> 10);
        out[p++] = regs[b | 2];
        out[p++] = regs[b | 3] & 0x3F;
        out[p++] = regs[b | 4];
        out[p++] = level;
        out[p++] = ((non >> v) & 1 ? FLAG_NOISE : 0) | ((this.konMask >> v) & 1 ? FLAG_KON : 0);
      }
      this.konMask = 0;
      for (const i of this.pendingPitch) this.pitchSoon[i] = this.voicePitch(this.keys[i] >> 8);
      this.pendingPitch.length = 0;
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
        const voices = emu.dsp.voices;
        for (let i = 0; i < 8; i++) {
          if (voices[i].env > 0) { this.lastSound = emu.samplesPlayed; break; }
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
        if (pos >= MAX_SEC * SAMPLE_RATE) return this.finish(this.detectLoop(false) || { type: 'none', scanned: pos });
      }
      return null;
    }

    finish(result) {
      this.emu.dsp.onKeyOn = null;
      this.result = result;
      return result;
    }

    // usePitch: false ignores the notes and compares only voice, sample and timing (last resort when nothing repeats)
    detectLoop(usePitch = true) {
      const t = this.times, k = this.keys, n = t.length;
      if (n < 16) return null;
      for (let p = 1; p <= n >> 1; p++) {
        if (k[n - 1] !== k[n - 1 - p]) continue;
        // Each event must recur one period later with the same voice/sample and note
        // (a steady arpeggio over changing chords repeats in rhythm long before the song loops).
        // Drivers that accumulate fractional tempo shift notes by a tick between
        // iterations, so the period is compared with a tolerance.
        const period = t[n - 1] - t[n - 1 - p];
        if (period < MIN_PERIOD) continue;
        let i = n - 1;
        while (i - p >= 0 && k[i] === k[i - p] && Math.abs(t[i] - t[i - p] - period) <= TOLERANCE
          && (!usePitch || this.samePitch(i, i - p))) i--;
        const s = i + 1; // every event from s onwards repeats the event p earlier
        if (n - s < p) continue;
        if (this.emu.samplesPlayed - t[s] < Math.max(MIN_CONFIRM, period)) continue;
        return this.mainLoop({ type: 'loop', loopStart: t[s - p], loopEnd: t[s] });
      }
      return null;
    }

    // Some songs loop a part (usually drums) on a length of its own, so everything lines up again only after several
    // passes (FF5 "Fate in Haze": 63 s for the song, 17 s for the drums, 253 s until both meet). The loop one hears is
    // the one most notes follow. If any part needs the full period by itself (say a melody that changes from pass to
    // pass), the song really takes that long and is left alone.
    mainLoop(loop) {
      const t = this.times, k = this.keys, start = loop.loopStart, full = loop.loopEnd - start;
      const tol = PART_TOLERANCE;
      const same = (i, j) => k[i] === k[j] && this.samePitch(i, j);
      const parts = [[], [], [], [], [], [], [], []];
      for (let i = 0; i < t.length; i++) if (t[i] >= start) parts[k[i] >> 8].push(i);
      const used = parts.filter((ev) => ev.length);

      // the shortest period with which a part repeats all the way from the loop start
      const ownPeriod = (ev) => {
        const last = ev.length - 1;
        for (let p = 1; p <= ev.length >> 1; p++) {
          const period = t[ev[last]] - t[ev[last - p]];
          if (period > full * 0.6) break;
          let i = last;
          while (i >= p && same(ev[i], ev[i - p]) && Math.abs(t[ev[i]] - t[ev[i - p]] - period) <= tol) i--;
          if (i < p) return period;
        }
        return full;
      };
      const repeats = (ev, period) => {
        let j = 0;
        for (const i of ev) {
          const at = t[i] - period;
          if (at < start - tol) continue;
          while (j < ev.length && t[ev[j]] < at - tol) j++;
          let m = j;
          while (m < ev.length && t[ev[m]] <= at + tol && !same(i, ev[m])) m++;
          if (m >= ev.length || t[ev[m]] > at + tol) return false;
        }
        return true;
      };
      const own = used.map(ownPeriod);
      if (own.includes(full)) return loop;
      const notes = used.reduce((n, ev) => n + ev.length, 0);
      let best = null;
      for (const o of own) {
        const passes = Math.round(full / o), period = full / passes;
        if (period < MIN_PERIOD || Math.abs(period - o) > tol) continue;
        const kept = used.reduce((n, ev) => n + (repeats(ev, period) ? ev.length : 0), 0);
        if (!best || kept > best.kept || (kept === best.kept && period > best.period)) best = { kept, period };
      }
      if (!best || best.kept < notes * 2 / 3) return loop;
      return { type: 'loop', loopStart: start, loopEnd: start + Math.round(best.period) };
    }

    // Snapshots taken since index `from`
    snapshotsFrom(from) {
      const out = [];
      const snaps = this.emu.snaps;
      for (let i = from; i < snaps.length; i++) if (snaps[i]) out.push({ k: i, state: snaps[i] });
      return out;
    }

    // New piano-roll frames and sample analyses since the last call
    takeRoll() {
      const start = this.framesSent;
      const data = this.frameData.slice(start * FRAME_BYTES, this.frameCount * FRAME_BYTES);
      this.framesSent = this.frameCount;
      const samples = this.newSamples;
      this.newSamples = [];
      return { start, count: this.frameCount - start, data, samples, env: this.takeEnv() };
    }
  }

  // The samples a scanned song played, with a copy of its RAM (for borrowing them in another song)
  function sampleSummary(scanner) {
    const ram = scanner.emu.smp.ram, dir = scanner.emu.dsp.regs[0x5D];
    const list = Object.values(scanner.samples).map((s) => {
      const d = (dir * 0x100 + s.srcn * 4) & 0xFFFF;
      const loop = ram[(d + 2) & 0xFFFF] | (ram[(d + 3) & 0xFFFF] << 8);
      return { srcn: s.srcn, start: s.start, loop, baseHz: s.baseHz };
    }).sort((a, b) => a.srcn - b.srcn);
    return { mem: ram.slice(), list };
  }

  const api = { SongScanner, analyzeSample, decodeSample, sampleSummary, FRAME, FRAME_BYTES, FLAG_NOISE, FLAG_KON };
  if (isNode) module.exports = api;
  else global.SPCScan = api;
})(typeof window !== 'undefined' ? window : globalThis);
