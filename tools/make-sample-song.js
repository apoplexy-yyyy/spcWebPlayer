// Generates samples/clash-of-rivals.spc: an original 8-channel battle-style song.
// Everything (driver, instruments, score) is made here from scratch.
// Usage: node tools/make-sample-song.js
'use strict';
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- timing
const TIMER_DIV = 170;             // timer0 8 kHz / 170 = 47.06 Hz tick (21.25 ms)
const TPS = 4;                     // ticks per 16th note -> 16th = 85 ms, ~176.5 BPM
const BAR = 16 * TPS;

// ---------------------------------------------------------------- memory map
const DIR = 0x0300;
const SAMPLE_BASE = 0x0400;
const ESA = 0xC0;                  // echo buffer $C000
const EDL = 6;                     // 96 ms, 12 KB -> $C000-$EFFF
const STREAM_LIMIT = ESA << 8;

// ---------------------------------------------------------------- BRR encoder
const clamp16 = (x) => (x > 32767 ? 32767 : x < -32768 ? -32768 : x);
const s16 = (x) => ((x & 0xFFFF) ^ 0x8000) - 0x8000;

function decodeSample(nib, shift, filter, p1, p2) {
  let s = (nib << shift) >> 1;
  if (shift >= 0x0D) s = (s >> 25) << 11;
  const q2 = p2 >> 1;
  if (filter === 2) { s += p1; s -= q2; s += q2 >> 4; s += (p1 * -3) >> 6; }
  else if (filter === 3) { s += p1; s -= q2; s += (p1 * -13) >> 7; s += (q2 * 3) >> 4; }
  else if (filter === 1) { s += p1 >> 1; s += (-p1) >> 5; }
  return s16(clamp16(s) * 2);
}

// pcm: Float32Array in [-1, 1], length a multiple of 16. loopBlock: block index or -1.
function encodeBRR(pcm, loopBlock) {
  const nBlocks = pcm.length / 16;
  const out = [];
  let p1 = 0, p2 = 0;
  for (let b = 0; b < nBlocks; b++) {
    const target = [];
    for (let i = 0; i < 16; i++) target.push(Math.round(pcm[b * 16 + i] * 32000));
    const filters = (loopBlock >= 0 || b === 0) ? [0] : [0, 1, 2, 3];
    let best = null;
    for (const f of filters) {
      for (let shift = 0; shift <= 12; shift++) {
        let q1 = p1, q2 = p2, err = 0;
        const nibs = [];
        for (let i = 0; i < 16; i++) {
          let bestN = 0, bestS = 0, bestE = Infinity;
          for (let n = -8; n <= 7; n++) {
            const s = decodeSample(n, shift, f, q1, q2);
            const e = Math.abs(s - target[i]);
            if (e < bestE) { bestE = e; bestN = n; bestS = s; }
          }
          nibs.push(bestN);
          err += bestE * bestE;
          q2 = q1; q1 = bestS;
        }
        if (!best || err < best.err) best = { err, f, shift, nibs, q1, q2 };
      }
    }
    const last = b === nBlocks - 1;
    out.push((best.shift << 4) | (best.f << 2) | (last && loopBlock >= 0 ? 2 : 0) | (last ? 1 : 0));
    for (let i = 0; i < 16; i += 2) out.push(((best.nibs[i] & 15) << 4) | (best.nibs[i + 1] & 15));
    p1 = best.q1; p2 = best.q2;
  }
  return out;
}

// ---------------------------------------------------------------- instruments
function normalize(a, peak) {
  let m = 0;
  for (const x of a) m = Math.max(m, Math.abs(x));
  for (let i = 0; i < a.length; i++) a[i] = (a[i] / m) * peak;
  return a;
}
// Single-cycle or multi-cycle additive wave: partials = [[harmonic, amp, phase]]
function additive(len, cycles, partials) {
  const a = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let x = 0;
    for (const [h, amp, ph] of partials) x += amp * Math.sin((2 * Math.PI * h * cycles * i) / len + (ph || 0));
    a[i] = x;
  }
  return a;
}
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296) * 2 - 1;

const BASE_HZ = 500; // pitched samples: 64-sample period, pitch $1000 = 500 Hz

const instruments = {};
function defInst(name, pcm, loopBlock, adsr1, adsr2) {
  instruments[name] = { pcm, loopBlock, adsr1, adsr2 };
}

// Brass lead: bright saw-like spectrum with a slightly hollow middle.
{
  const parts = [];
  for (let h = 1; h <= 12; h++) parts.push([h, (1 / Math.pow(h, 0.85)) * (h === 2 || h === 3 ? 1.25 : 1), h * 0.3]);
  defInst('brass', normalize(additive(64, 1, parts), 0.85), 0, 0xCF, 0xAA);
}
// String ensemble: three detuned saws (63/64/65 cycles in 4096 samples).
{
  const len = 4096, a = new Float32Array(len);
  for (const c of [63, 64, 65]) {
    const ph = rnd() * Math.PI;
    for (let i = 0; i < len; i++) {
      let x = 0;
      for (let h = 1; h <= 9; h++) x += Math.sin((2 * Math.PI * h * c * i) / len + ph * h) / h;
      a[i] += x;
    }
  }
  defInst('strings', normalize(a, 0.85), 0, 0xAA, 0xC8);
}
// Bass: round saw, quick pluck.
{
  const parts = [];
  for (let h = 1; h <= 8; h++) parts.push([h, 1 / Math.pow(h, 1.25), 0]);
  defInst('bass', normalize(additive(64, 1, parts), 0.85), 0, 0xDF, 0x8E);
}
// Guitar: overdriven saw.
{
  const parts = [];
  for (let h = 1; h <= 10; h++) parts.push([h, 1 / h, 0]);
  const a = additive(64, 1, parts);
  normalize(a, 1);
  for (let i = 0; i < a.length; i++) a[i] = Math.tanh(a[i] * 3.2);
  defInst('guitar', normalize(a, 0.8), 0, 0xBF, 0xCC);
}
// Pluck: bright 25% pulse with a quick decay, for wide arpeggios.
{
  const parts = [];
  for (let h = 1; h <= 14; h++) parts.push([h, Math.sin((Math.PI * h) / 4) / h, -Math.PI / 2]);
  defInst('pluck', normalize(additive(64, 1, parts), 0.85), 0, 0xFF, 0x70);
}
// Kick (16 kHz one-shot): pitch-swept sine.
{
  const n = 4800, a = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    const f = 48 + 120 * Math.exp(-t / 0.03);
    ph += (2 * Math.PI * f) / 16000;
    a[i] = Math.sin(ph) * Math.exp(-t / 0.16) + (i < 40 ? rnd() * 0.4 * (1 - i / 40) : 0);
  }
  for (let i = n - 160; i < n; i++) a[i] *= (n - i) / 160;
  defInst('kick', normalize(a, 0.9), -1, 0x8F, 0xE0);
}
// Snare (16 kHz one-shot): noise burst over a short tone.
{
  const n = 3520, a = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    a[i] = rnd() * 0.75 * Math.exp(-t / 0.055) + Math.sin(2 * Math.PI * 190 * t) * 0.5 * Math.exp(-t / 0.035);
  }
  for (let i = n - 160; i < n; i++) a[i] *= (n - i) / 160;
  defInst('snare', normalize(a, 0.85), -1, 0x8F, 0xE0);
}
// Cymbal uses the DSP noise generator (on a looping sample so the voice keeps running).
instruments.crash = { srcnOf: 'bass', adsr1: 0x8F, adsr2: 0xF2, noise: true };

// ---------------------------------------------------------------- score helpers
const PC = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
function noteNum(s) {
  const m = /^([a-g])(#|b)?(\d)$/.exec(s);
  if (!m) throw new Error('bad note ' + s);
  return (Number(m[3]) + 1) * 12 + PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
}
// "a4:4 d5:4 r:2 @strings e5:2" -> [{midi|null, len, inst}]
function parseMel(str, inst) {
  const out = [];
  for (const tok of str.trim().split(/\s+/)) {
    if (tok[0] === '@') { inst = tok.slice(1); continue; }
    const [n, l] = tok.split(':');
    out.push({ midi: n === 'r' ? null : noteNum(n), len: Number(l), inst });
  }
  return out;
}
function chordOf(name) {
  const m = /^([A-G])(#|b)?(m?)$/.exec(name);
  const root = (PC[m[1].toLowerCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
  const minor = m[3] === 'm';
  return { root, tones: [root, (root + (minor ? 3 : 4)) % 12, (root + 7) % 12] };
}
const inRange = (pc, lo, hi) => { for (let n = lo; n <= hi; n++) if (n % 12 === pc) return n; return lo; };

// ---------------------------------------------------------------- the song (original material)
const MEL_A = [
  // phrase ends rest so the arpeggio and harmony come through
  'a4:4 d5:4 e5:2 f5:2 e5:2 d5:2', 'c5:2 d5:2 a4:8 r:4', 'bb4:4 d5:4 f5:4 g5:2 f5:2', 'e5:6 d5:2 c5:4 r:4',
  'f5:4 a5:4 g5:2 f5:2 e5:2 f5:2', 'd5:8 r:6 d5:1 e5:1', 'f5:4 g5:4 bb5:4 a5:2 g5:2', 'a5:8 r:4 e5:2 c#5:2',
  'd5:4 f5:2 a5:6 g5:2 f5:2', 'c6:6 a5:2 f5:4 r:4', 'd5:4 f5:4 bb5:6 a5:2', 'g5:8 r:8',
  'r:16', 'r:12 d5:2 f5:2', 'e5:8 c#5:4 r:4', 'r:8 bb5:2 a5:2 g5:2 e5:2',
];
const CH_A = ['Dm', 'Dm', 'Bb', 'C', 'Dm', 'Dm', 'Gm', 'A', 'Dm', 'F', 'Bb', 'C', 'Gm', 'Bb', 'A', 'A'];

const sections = [
  { name: 'intro1', chords: ['Dm', 'Dm', 'Dm', 'Dm'], riff: [[50, 0], [50, 1], [50, 0], [50, 1]],
    drums: ['quarter', 'quarter', 'beat', 'beat'], fill: true, noPad: true, arp: true },
  { name: 'intro2', chords: ['Dm', 'Bb', 'C', 'A'],
    lead: ['d5:3 d5:3 f5:2 a5:8', 'bb5:3 a5:3 f5:2 d5:8', 'e5:3 g5:3 c6:2 g5:8', 'a5:3 g5:3 e5:2 c#5:8'],
    harm: 'fanfare', bass: 'drive', gtr: 'chug', drums: 'beat', arp: true, fill: true },
  { name: 'A', chords: CH_A, lead: MEL_A, arp: [8, 9, 10, 11, 12, 13, 14, 15], arpSkip: true, kime: [7], harm: 'pulse', bass: 'drive', gtr: 'chug', drums: 'beat', fill: true, crash4: true },
  { name: 'B', chords: ['Bb', 'C', 'Am', 'Dm', 'Bb', 'C', 'F', 'A', 'Gm', 'Gm', 'C', 'C'], leadInst: 'strings',
    lead: ['d5:8 f5:8', 'e5:8 g5:8', 'e5:12 c5:4', 'd5:12 r:4', 'f5:8 bb5:8', 'a5:8 g5:4 e5:4', 'f5:8 a5:8', 'c#5:8 r:8',
      'r:16', 'r:8 bb5:4 a5:4', 'g5:12 r:4', '@brass g4:1 a4:1 bb4:1 c5:1 d5:1 e5:1 f5:1 g5:1 a5:2 bb5:2 a5:2 g5:2'],
    harm: 'pad', bass: 'drive', gtr: 'quarter', drums: 'light', arp: true, kime: [7], fill: true, fillEnd: 'kick', vel: 0.85, crash4: true },
  // ---- loop starts here
  { name: 'C', loopStart: true, chords: ['F', 'C', 'Dm', 'Bb', 'F', 'C', 'Bb', 'C', 'F', 'Am', 'Dm', 'Bb', 'Gm', 'C', 'A', 'A'],
    lead: ['c5:2 f5:2 a5:8 g5:2 f5:2', 'g5:6 e5:2 c5:4 r:4', 'd5:2 f5:2 a5:6 bb5:2 a5:4', 'f5:8 r:8',
      'a5:4 c6:4 a5:4 f5:4', 'g5:8 e5:4 r:4', 'f5:4 d5:4 bb4:4 d5:4', 'c5:8 r:8',
      'r:16', 'r:8 e5:2 d5:2 c5:2 e5:2', 'f5:4 e5:2 d5:2 a5:4 f5:4', 'bb5:8 r:8',
      'g5:4 bb5:4 d6:4 c6:2 bb5:2', 'c6:8 g5:4 e5:4', 'a5:4 g5:2 f5:2 e5:4 c#5:4', 'e5:8 r:8'],
    harm: 'stab', bass: 'gallop', gtr: 'arp', drums: 'drive', arp: true, arpSkip: true, kime: [7, 13], fill: true, crash4: true },
  { name: 'D', chords: ['Gm', 'Dm', 'Bb', 'A', 'Gm', 'Dm', 'Eb', 'A'],
    lead: ['g5:8 bb5:4 a5:4', 'f5:12 r:4', 'd5:4 f5:4 bb5:8', 'a5:8 r:8', 'bb5:8 d6:4 c6:4', 'a5:12 r:4', 'r:8 bb5:4 g5:4', 'a5:8 c#6:4 e6:4'],
    harm: 'pad', bass: 'half', gtr: 'sustain', drums: 'half', fill: true, vel: 0.9, crash4: true },
  { name: 'A2', chords: CH_A.slice(0, 8), lead: MEL_A.slice(0, 8), arp: [4, 5, 6, 7], kime: [3], harm: 'pulse', bass: 'drive', gtr: 'chug', drums: 'beat', fill: true, crash4: true },
  { name: 'turn', chords: ['Dm', 'Dm', 'Bb', 'C'], riff: [[50, 0], [50, 1], [46, 0], [48, 1]], harm: 'stab', drums: 'beat', arp: true, fill: true },
];

const RIFF = [[0, 0, 3, 0, 5, 0, 7, 5], [0, 0, 10, 0, 8, 7, 5, 3]];
const HARM = {
  fanfare: [[0, 3], [3, 3], [6, 2], [8, 8]],
  pulse: [[0, 2], [2, 2], [4, 2], [6, 2], [8, 2], [10, 2], [12, 2], [14, 2]],
  stab: [[0, 3], [3, 3], [6, 4], [10, 2], [12, 4]],
  pad: [[0, 16]],
};
// "kime": the rhythm section hits these syncopated accents together
const KIME = [[0, 3], [3, 3], [6, 4], [10, 2], [12, 4]];
const KIME_DRUMS = { 0: 'kick', 3: 'kick', 6: 'kick', 10: 'kick', 12: 'snare', 14: 'snare', 15: 'snare' };
const BASS = {
  drive: [[0, 2, 0], [2, 2, 0], [4, 2, 12], [6, 2, 0], [8, 2, 0], [10, 2, 0], [12, 2, 12], [14, 2, 7]],
  gallop: [[0, 2, 0], [2, 1, 0], [3, 1, 0], [4, 2, 12], [6, 1, 0], [7, 1, 0], [8, 2, 0], [10, 1, 0], [11, 1, 0], [12, 2, 12], [14, 2, 7]],
  half: [[0, 6, 0], [6, 2, 0], [8, 6, 0], [14, 2, 7]],
};
const GTR = {
  chug: [0, 0, 7, 0, 12, 0, 7, 0].map((iv, i) => [i * 2, 2, iv]),
  arp: [0, 12, 7, 12, 0, 12, 7, 12].map((iv, i) => [i * 2, 2, iv]),
  quarter: [[0, 4, 0], [4, 4, 7], [8, 4, 12], [12, 4, 7]],
  sustain: [[0, 8, 0], [8, 8, 7]],
};
const DRUMS = {
  quarter: { 0: 'kick', 4: 'kick', 8: 'kick', 12: 'kick' },
  beat: { 0: 'kick', 4: 'snare', 8: 'kick', 10: 'kick', 12: 'snare' },
  drive: { 0: 'kick', 3: 'kick', 4: 'snare', 8: 'kick', 11: 'kick', 12: 'snare', 14: 'kick' },
  light: { 0: 'kick', 4: 'snare', 8: 'kick', 12: 'snare' },
  half: { 0: 'kick', 8: 'snare', 11: 'kick' },
};
// voice -> base volume L/R
const PAN = [[0x48, 0x48], [0x50, 0x34], [0x22, 0x36], [0x20, 0x2C], [0x50, 0x50], [0x34, 0x24], [0x1C, 0x24], [0x58, 0x58]];
const GAP = { pluck: 1, brass: 1, strings: 0, bass: 1, guitar: 3, kick: 0, snare: 0, crash: 0 };

// ---------------------------------------------------------------- build note list
const notes = []; // {v, t, dur, midi, inst, vel, legato, vib, oneShot}
const add = (n) => notes.push(n);
let bar = 0, loopTick = -1;
const harmPrev = [69, 62];
let arpPhase = 0;
const ARP_LO = 50, ARP_HI = 86; // D3..D6: up and down across three octaves in 16ths

for (const sec of sections) {
  if (sec.loopStart) loopTick = bar * BAR;
  const vel = sec.vel || 1;
  sec.chords.forEach((cname, bi) => {
    const t0 = (bar + bi) * BAR;
    const ch = chordOf(cname);
    const lastBar = bi === sec.chords.length - 1;
    const kime = !!(sec.kime && sec.kime.includes(bi));
    // lead (v0)
    if (sec.lead) {
      let pos = 0;
      for (const n of parseMel(sec.lead[bi], sec.leadInst || 'brass')) {
        if (n.midi !== null) add({ v: 0, t: t0 + pos * TPS, dur: n.len * TPS, midi: n.midi, inst: n.inst, vel, vib: n.len >= 6 });
        pos += n.len;
      }
      if (pos !== 16) throw new Error(`${sec.name} bar ${bi + 1}: ${pos}/16`);
    }
    // wide arpeggio (v1) on chord tones
    const arp = sec.arp === true || (Array.isArray(sec.arp) && sec.arp.includes(bi));
    if (arp) {
      const tones = [];
      for (let n = ARP_LO; n <= ARP_HI; n++) if (ch.tones.includes(n % 12)) tones.push(n);
      const period = 2 * (tones.length - 1);
      for (let p = 0; p < 16; p++, arpPhase++) {
        const k = arpPhase % period;
        if (sec.arpSkip && bi % 2 === 1 && p % 4 === 3) continue; // galloping variation
        add({ v: 1, t: t0 + p * TPS, dur: TPS, midi: tones[k < tones.length ? k : period - k], inst: 'pluck', vel });
      }
    }
    // harmony (v1, v2)
    if (sec.harm) {
      const pick = (prev, lo, hi, avoid) => {
        let best = null;
        for (let n = lo; n <= hi; n++) {
          const pc = n % 12;
          if (!ch.tones.includes(pc) || pc === avoid) continue;
          const d = Math.abs(n - prev) + (pc === ch.root ? 1.5 : 0);
          if (best === null || d < best.d) best = { n, d };
        }
        return best.n;
      };
      const h1 = pick(harmPrev[0], 62, 74, -1);
      const h2 = pick(harmPrev[1], 55, 66, h1 % 12);
      harmPrev[0] = h1; harmPrev[1] = h2;
      const inst = sec.harm === 'pad' ? 'strings' : 'brass';
      for (const [p, l] of HARM[sec.harm]) {
        if (!arp && !kime) add({ v: 1, t: t0 + p * TPS, dur: l * TPS, midi: h1, inst, vel: vel * 0.9, legato: inst === 'strings' });
        if (!kime) add({ v: 2, t: t0 + p * TPS, dur: l * TPS, midi: h2, inst, vel: vel * 0.9, legato: inst === 'strings' });
      }
      if (kime) {
        for (const [p, l] of KIME) {
          if (!arp) add({ v: 1, t: t0 + p * TPS, dur: l * TPS, midi: h1, inst: 'brass', vel });
          add({ v: 2, t: t0 + p * TPS, dur: l * TPS, midi: h2, inst: 'brass', vel });
        }
      }
    }
    // low strings (v3): chord third, sustained
    if (!sec.noPad) add({ v: 3, t: t0, dur: BAR, midi: inRange(ch.tones[1], 41, 52), inst: 'strings', vel, legato: true });
    // bass (v4) and guitar (v5)
    if (sec.riff) {
      const [base, which] = sec.riff[bi];
      RIFF[which].forEach((iv, i) => {
        add({ v: 5, t: t0 + i * 2 * TPS, dur: 2 * TPS, midi: base + iv, inst: 'guitar', vel });
        add({ v: 4, t: t0 + i * 2 * TPS, dur: 2 * TPS, midi: base - 12 + iv, inst: 'bass', vel });
      });
    } else if (kime) {
      const broot = inRange(ch.root, 26, 37), groot = inRange(ch.root, 40, 51);
      KIME.forEach(([p, l], i) => {
        add({ v: 4, t: t0 + p * TPS, dur: l * TPS, midi: broot + (i === 4 ? 12 : 0), inst: 'bass', vel });
        add({ v: 5, t: t0 + p * TPS, dur: l * TPS, midi: groot + (i % 2 ? 7 : 0), inst: 'guitar', vel });
      });
    } else {
      const broot = inRange(ch.root, 26, 37), groot = inRange(ch.root, 40, 51);
      for (const [p, l, iv] of BASS[sec.bass]) add({ v: 4, t: t0 + p * TPS, dur: l * TPS, midi: broot + iv, inst: 'bass', vel });
      for (const [p, l, iv] of GTR[sec.gtr]) add({ v: 5, t: t0 + p * TPS, dur: l * TPS, midi: groot + iv, inst: 'guitar', vel: vel * 0.9 });
    }
    // cymbal (v6)
    if (bi === 0 || (sec.crash4 && bi % 4 === 0)) add({ v: 6, t: t0, dur: BAR, midi: null, inst: 'crash', vel: 1, oneShot: true });
    // drums (v7)
    const pat = { ...(kime ? KIME_DRUMS : DRUMS[Array.isArray(sec.drums) ? sec.drums[bi] : sec.drums]) };
    const accent = {};
    if (!kime && !lastBar && sec.drums !== 'half' && !Array.isArray(sec.drums)) {
      if (bi % 2 === 1 && !pat[7] && !pat[6]) pat[7] = 'kick';                       // push into beat 3
      if (bi % 4 === 3) { pat[14] = 'snare'; pat[15] = 'snare'; accent[14] = 0.7; accent[15] = 0.85; } // small fill
    }
    for (let p = 0; p < 16; p++) {
      let d = pat[p], dv = vel * (accent[p] || 1);
      if (sec.fill && lastBar && p >= 8) { d = p === 15 && sec.fillEnd ? sec.fillEnd : 'snare'; dv = vel * (0.6 + 0.4 * (p - 8) / 7); }
      if (d) add({ v: 7, t: t0 + p * TPS, dur: TPS, midi: null, inst: d, vel: dv, oneShot: true });
    }
  });
  bar += sec.chords.length;
}
const endTick = bar * BAR;

// ---------------------------------------------------------------- sample directory / RAM image
const file = new Uint8Array(0x10200);
const RAM = 0x100;
const ram = (addr, bytes) => { for (let i = 0; i < bytes.length; i++) file[RAM + addr + i] = bytes[i]; };

const srcnOf = {};
let addr = SAMPLE_BASE, srcn = 0;
for (const [name, ins] of Object.entries(instruments)) {
  if (ins.noise) continue;
  const brr = encodeBRR(ins.pcm, ins.loopBlock);
  ram(addr, brr);
  const loop = addr + Math.max(0, ins.loopBlock) * 9;
  ram(DIR + srcn * 4, [addr & 0xFF, addr >> 8, loop & 0xFF, loop >> 8]);
  srcnOf[name] = srcn++;
  addr += brr.length;
}
srcnOf.crash = srcnOf[instruments.crash.srcnOf];
const STREAM = addr;

// ---------------------------------------------------------------- event stream
const pitchOf = (inst, midi) => {
  if (midi === null) return 0x0800; // drums recorded at 16 kHz; noise ignores pitch
  return Math.min(0x3FFF, Math.round((4096 * 440 * Math.pow(2, (midi - 69) / 12)) / BASE_HZ));
};
const ticks = [];
for (let t = 0; t < endTick; t++) ticks.push({ kon: [], koff: 0, vib: [] });

const byVoice = [...Array(8)].map(() => []);
notes.sort((a, b) => a.t - b.t).forEach((n) => byVoice[n.v].push(n));
byVoice.forEach((list) => {
  list.forEach((n, i) => {
    ticks[n.t].kon.push(n);
    const next = list[i + 1];
    const end = n.t + n.dur;
    if (!n.oneShot && !(n.legato && next && next.t === end)) {
      const off = Math.max(n.t + 1, end - GAP[n.inst]);
      if (off < endTick && !(next && next.t <= off)) ticks[off].koff |= 1 << n.v;
    }
    if (n.vib) {
      const stop = Math.min(end - GAP[n.inst], next ? next.t : endTick);
      for (let t = n.t + 8; t < stop; t++) ticks[t].vib.push({ n, phase: t - n.t - 8 });
    }
  });
});

const stream = [];
let loopOffset = -1;
let cache;
const resetCache = () => { cache = { kof: -1, srcn: Array(8).fill(-1), adsr: Array(8).fill(-1), pitch: Array(8).fill(-1), vol: Array(8).fill(-1) }; };
resetCache();
for (let t = 0; t < endTick; t++) {
  if (t === loopTick) { loopOffset = stream.length; resetCache(); }
  const tk = ticks[t];
  const w = [];
  const reg = (r, v) => w.push(r, v & 0xFF);
  let konMask = 0;
  tk.kon.forEach((n) => (konMask |= 1 << n.v));
  const koff = tk.koff & ~konMask;
  if (tk.kon.length || koff !== cache.kof) {
    if (koff !== cache.kof || (konMask & cache.kof)) { reg(0x5C, koff); cache.kof = koff; }
  }
  for (const n of tk.kon) {
    const b = n.v << 4, ins = instruments[n.inst];
    const s = srcnOf[n.inst];
    if (cache.srcn[n.v] !== s) { reg(b + 4, s); cache.srcn[n.v] = s; }
    const adsr = (ins.adsr1 << 8) | ins.adsr2;
    if (cache.adsr[n.v] !== adsr) { reg(b + 5, ins.adsr1); reg(b + 6, ins.adsr2); cache.adsr[n.v] = adsr; }
    const p = pitchOf(n.inst, n.midi);
    if (cache.pitch[n.v] !== p) { reg(b + 2, p & 0xFF); reg(b + 3, p >> 8); cache.pitch[n.v] = p; }
    const vl = Math.round(PAN[n.v][0] * n.vel), vr = Math.round(PAN[n.v][1] * n.vel);
    const vol = (vl << 8) | vr;
    if (cache.vol[n.v] !== vol) { reg(b + 0, vl); reg(b + 1, vr); cache.vol[n.v] = vol; }
  }
  for (const { n, phase } of tk.vib) {
    if (phase & 1) continue; // update every other tick
    const cents = 16 * Math.min(1, phase / 16) * Math.sin((2 * Math.PI * phase) / 8);
    const p = Math.round(pitchOf(n.inst, n.midi) * Math.pow(2, cents / 1200));
    if (cache.pitch[n.v] !== p) { reg((n.v << 4) + 2, p & 0xFF); reg((n.v << 4) + 3, p >> 8); cache.pitch[n.v] = p; }
  }
  if (konMask) reg(0x4C, konMask);
  if (w.length / 2 > 254) throw new Error('too many writes at tick ' + t);
  stream.push(w.length / 2, ...w);
}
stream.push(0xFF);
if (STREAM + stream.length > STREAM_LIMIT) throw new Error(`stream too large: ends at $${(STREAM + stream.length).toString(16)}`);
ram(STREAM, stream);
const LOOP = STREAM + loopOffset;

// ---------------------------------------------------------------- driver at $0200
const lo = (x) => x & 0xFF, hi = (x) => x >> 8;
ram(0x0200, [
  0x8F, TIMER_DIV, 0xFA,     // MOV $FA,#div     timer0 period
  0x8F, 0x01, 0xF1,          // MOV $F1,#$01     start timer0
  0x8F, lo(STREAM), 0x00,    // MOV $00,#lo      stream pointer
  0x8F, hi(STREAM), 0x01,    // MOV $01,#hi
  0x8D, 0x00,                // MOV Y,#0
  // wait ($020E):
  0xE4, 0xFD,                // MOV A,$FD
  0xF0, 0xFC,                // BEQ wait
  // next ($0212):
  0xF7, 0x00,                // MOV A,[$00]+Y    write count
  0x3A, 0x00,                // INCW $00
  0x68, 0xFF,                // CMP A,#$FF
  0xF0, 0x14,                // BEQ restart
  0x5D,                      // MOV X,A
  0xF0, 0xF1,                // BEQ wait
  // w ($021D):
  0xF7, 0x00, 0xC4, 0xF2, 0x3A, 0x00, // $F2 <- register
  0xF7, 0x00, 0xC4, 0xF3, 0x3A, 0x00, // $F3 <- value
  0x1D,                      // DEC X
  0xD0, 0xF1,                // BNE w
  0x2F, 0xE0,                // BRA wait
  // restart ($022E):
  0x8F, lo(LOOP), 0x00,
  0x8F, hi(LOOP), 0x01,
  0x2F, 0xDC,                // BRA next (loop's first tick plays in this same tick)
]);

// ---------------------------------------------------------------- header, ID666, DSP
const hdr = 'SNES-SPC700 Sound File Data v0.30';
for (let i = 0; i < hdr.length; i++) file[i] = hdr.charCodeAt(i);
file[0x21] = 26; file[0x22] = 26; file[0x23] = 26; file[0x24] = 30;
file[0x25] = 0x00; file[0x26] = 0x02; // PC = $0200
file[0x2A] = 0x02; file[0x2B] = 0xEF;
const putText = (off, len, s) => { for (let i = 0; i < Math.min(len, s.length); i++) file[off + i] = s.charCodeAt(i); };
const SEC_PER_TICK = TIMER_DIV / 8000;
putText(0x2E, 32, 'Clash of Rivals');
putText(0x4E, 32, 'spcWebPlayer sample');
putText(0x6E, 16, 'generated');
putText(0x7E, 32, 'Original song, free to use');
putText(0x9E, 11, '12/09/2026');
putText(0xA9, 3, '134');
putText(0xAC, 5, '10000');
putText(0xB1, 32, 'spcWebPlayer');

const dsp = new Uint8Array(128);
for (let v = 0; v < 8; v++) {
  dsp[(v << 4) + 0x05] = 0x8F; dsp[(v << 4) + 0x06] = 0xE0;
}
dsp[0x0C] = 0x2C; dsp[0x1C] = 0x2C;   // MVOL
dsp[0x2C] = 0x1C; dsp[0x3C] = 0x1C;   // EVOL
dsp[0x6C] = 0x1E;                     // FLG: echo on, noise clock 16 kHz
dsp[0x0D] = 0x28;                     // EFB
dsp[0x3D] = 0x40;                     // NON: voice 7 (cymbal) uses noise
dsp[0x4D] = 0x2F;                     // EON: lead, harmony, low strings, guitar
dsp[0x5D] = DIR >> 8;
dsp[0x6D] = ESA;
dsp[0x7D] = EDL;
dsp[0x0F] = 0x7F;                     // FIR C0
file.set(dsp, 0x10100);

const out = path.join(__dirname, '..', 'samples', 'clash-of-rivals.spc');
fs.writeFileSync(out, file);
console.log('wrote', out);
console.log(`samples $${SAMPLE_BASE.toString(16)}-$${STREAM.toString(16)}, stream ${stream.length} bytes, ends $${(STREAM + stream.length).toString(16)}`);
console.log(`intro ${(loopTick * SEC_PER_TICK).toFixed(2)} s, loop ${((endTick - loopTick) * SEC_PER_TICK).toFixed(2)} s, ${notes.length} notes`);
