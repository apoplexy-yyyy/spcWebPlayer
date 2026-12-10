// Timbre features of an instrument sample, and grouping of similar ones ("楽器ごと").
// Works in pages, workers and node. Features come from the waveform:
//  - harmonic profile (dB relative to the strongest harmonic; does not depend on pitch)
//  - spectral envelope in absolute frequency (cepstrum)
//  - brightness, harmonic-to-noise ratio, attack time and noisiness, looped or one-shot
// Grouping also uses how the song plays them: shared envelope (ADSR) settings and note ranges.
(function (global) {
  'use strict';

  const hann = (i, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));

  // magnitude at frequency f over buf (Hann window)
  function mag(buf, f, sr) {
    const n = buf.length, w = (2 * Math.PI * f) / sr;
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) { const v = buf[i] * hann(i, n); re += v * Math.cos(w * i); im += v * Math.sin(w * i); }
    return Math.hypot(re, im) / n;
  }

  // pcm: decoded sample, loop: index where the loop starts (-1 = one-shot),
  // base: frequency (Hz) at the native rate, or 0 if unpitched; sr: native sample rate
  function features(pcm, loop, base, sr) {
    if (!pcm || pcm.length < 64) return null;
    const N = 4096;
    const seg = loop >= 0 && pcm.length - loop >= 16 ? pcm.subarray(loop) : pcm.subarray(Math.floor(pcm.length * 0.25));
    if (!seg.length) return null;
    const sus = new Float64Array(N);
    for (let i = 0; i < N; i++) sus[i] = seg[i % seg.length];

    let harm = null, centroid = 0, hnr = 0;
    if (base > 0) {
      const h = [];
      for (let k = 1; k <= 16; k++) h.push(base * k < sr / 2 ? mag(sus, base * k, sr) : 0);
      const mx = Math.max(...h, 1e-9);
      harm = h.map((x) => Math.max(-60, 20 * Math.log10(x / mx + 1e-9)));
      const lin = h.map((x) => x / mx);
      centroid = lin.reduce((s, x, i) => s + x * (i + 1), 0) / (lin.reduce((s, x) => s + x, 0) || 1);
      let hE = 0, nE = 0;
      for (let k = 1; k <= 8; k++) { hE += mag(sus, base * k, sr) ** 2; nE += mag(sus, base * (k + 0.5), sr) ** 2; }
      hnr = 10 * Math.log10(hE / (nE + 1e-9));
    }
    const B = 40, env = [];
    const fMax = Math.min(16000, sr / 2 - 500);
    for (let b = 0; b < B; b++) {
      const f = 80 * Math.pow(fMax / 80, b / (B - 1));
      let s = 0;
      for (const d of [-0.04, -0.02, 0, 0.02, 0.04]) s += mag(sus, f * (1 + d), sr) ** 2;
      env.push(10 * Math.log10(s / 5 + 1e-6));
    }
    const cep = [];
    for (let c = 1; c <= 12; c++) {
      let s = 0;
      for (let b = 0; b < B; b++) s += env[b] * Math.cos((Math.PI * c * (b + 0.5)) / B);
      cep.push(s / B);
    }
    let peak = 0;
    for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
    let run = 0, attack = pcm.length;
    const decay = Math.pow(0.999, 44100 / sr);
    for (let i = 0; i < pcm.length; i++) { run = Math.max(Math.abs(pcm[i]), run * decay); if (run >= peak * 0.9) { attack = i; break; } }
    const head = pcm.subarray(0, Math.min(pcm.length, Math.round(sr * 0.02)));
    let flat = 0;
    if (head.length > 256) {
      const m = [];
      for (let b = 0; b < 24; b++) m.push(mag(head, 200 * Math.pow(Math.min(80, fMax / 200), b / 23), sr) + 1e-9);
      const g = Math.exp(m.reduce((s, x) => s + Math.log(x), 0) / m.length), a = m.reduce((s, x) => s + x, 0) / m.length;
      flat = g / a;
    }
    const r2 = (x) => Math.round(x * 100) / 100;
    return {
      harm: harm && harm.map(r2), centroid: r2(centroid), hnr: r2(hnr), cep: cep.map(r2),
      attackMs: r2((attack / sr) * 1000), flat: r2(flat), looped: loop >= 0,
    };
  }

  // Smaller = more alike (about 1.8 for the closest pairs seen, 4-5 typical)
  function distance(a, b) {
    let harm;
    if (a.harm && b.harm) { let s = 0; for (let k = 0; k < 16; k++) s += (a.harm[k] - b.harm[k]) ** 2; harm = Math.sqrt(s / 16) / 12; }
    else harm = (a.harm || b.harm) ? 2 : 0;
    let s = 0;
    for (let c = 0; c < 12; c++) s += (a.cep[c] - b.cep[c]) ** 2;
    const env = Math.sqrt(s) / 6;
    const bright = Math.abs(a.centroid - b.centroid) / 2;
    const noise = Math.abs(a.hnr - b.hnr) / 15 + Math.abs(a.flat - b.flat) * 2;
    const attack = Math.abs(Math.log10((a.attackMs + 1) / (b.attackMs + 1)));
    const loop = a.looped === b.looped ? 0 : 0.7;
    return harm * 1.2 + env + bright * 0.6 + noise * 0.6 + attack * 0.5 + loop;
  }

  const THRESHOLD = 2.6;

  // Envelope profiles: src -> Map(setting -> share of its key-ons). A setting used (>= 10%) by many
  // instruments is a common default and says little, so its weight drops above 5 users.
  function envProfiles(srcs, env) {
    const prof = new Map(), users = new Map();
    for (const s of srcs) {
      const m = env && env.get(s);
      if (!m) continue;
      let total = 0;
      for (const n of m.values()) total += n;
      if (total < 3) continue;
      const p = new Map();
      for (const [k, n] of m) { p.set(k, n / total); if (n / total >= 0.1) users.set(k, (users.get(k) || 0) + 1); }
      prof.set(s, p);
    }
    const weight = (k) => { const n = users.get(k) || 1; return n <= 5 ? 1 : Math.max(0, 1 - (n - 5) * 0.25); };
    return { prof, weight };
  }

  // 0..1: how much two instruments are started with the same (distinctive) envelope settings
  function envSimilarity(E, a, b) {
    const pa = E.prof.get(a), pb = E.prof.get(b);
    if (!pa || !pb) return 0;
    let s = 0;
    for (const [k, x] of pa) { const y = pb.get(k); if (y) s += Math.min(x, y) * E.weight(k); }
    return s;
  }

  // Ranges that meet end to end (one sample per register of the same instrument) pull together;
  // ranges that overlap a lot (different parts playing at once) push apart.
  function rangeTerm(ra, rb) {
    if (!ra || !rb) return 0;
    const overlap = Math.min(ra.hi, rb.hi) - Math.max(ra.lo, rb.lo); // negative = gap
    if (overlap <= 3 && overlap >= -4) return -0.4;
    if (overlap >= 8) return 0.4;
    return 0;
  }

  // Distance used for grouping: the waveform distance, shrunk by shared envelope settings, plus the range term
  function combined(fa, fb, envSim, rterm) {
    if (!fa || !fb) return Infinity;
    return distance(fa, fb) * (1 - 0.6 * envSim) + rterm;
  }

  // srcs: instruments in display order; feat: src -> features.
  // opts: { threshold, env: Map(src -> Map(setting -> key-ons)), range: (src) => {lo, hi} | null }
  // Returns groups (arrays of src), each in display order, groups ordered by their first member.
  function cluster(srcs, feat, opts = {}) {
    const threshold = opts.threshold ?? THRESHOLD;
    const items = srcs.map((s) => feat[s] || null);
    const E = envProfiles(srcs, opts.env);
    const ranges = srcs.map((s) => (opts.range ? opts.range(s) : null));
    const D = new Map();
    const dist = (i, j) => {
      const k = i < j ? i * 4096 + j : j * 4096 + i;
      if (!D.has(k)) D.set(k, combined(items[i], items[j], envSimilarity(E, srcs[i], srcs[j]), rangeTerm(ranges[i], ranges[j])));
      return D.get(k);
    };
    let groups = srcs.map((_, i) => [i]);
    for (;;) {
      let best = null;
      for (let i = 0; i < groups.length; i++) {
        for (let j = i + 1; j < groups.length; j++) {
          let s = 0;
          for (const x of groups[i]) for (const y of groups[j]) s += dist(x, y);
          const d = s / (groups[i].length * groups[j].length);
          if (!best || d < best.d) best = { i, j, d };
        }
      }
      if (!best || best.d > threshold) break;
      groups[best.i] = groups[best.i].concat(groups[best.j]).sort((x, y) => x - y);
      groups.splice(best.j, 1);
    }
    groups.sort((g, h) => g[0] - h[0]);
    return groups.map((g) => g.map((i) => srcs[i]));
  }

  const api = { features, distance, cluster, envProfiles, envSimilarity, rangeTerm, combined, THRESHOLD };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.Timbre = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
