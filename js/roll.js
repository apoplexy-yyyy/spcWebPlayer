// Piano roll built directly from DSP pitch registers (no FFT).
(function (global) {
  'use strict';
  const tr = (k, v) => (window.I18N ? window.I18N.t(k, v) : k);

  const { COLORS } = global.SPCViz;
  // The PSF page loads this file without the SPC scanner, so fall back to its constants
  const { FRAME, FRAME_BYTES, FLAG_NOISE, FLAG_KON } = global.SPCScan || { FRAME: 320, FRAME_BYTES: 40, FLAG_NOISE: 1, FLAG_KON: 2 };
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const MIX_HEIGHT = 380;
  const BG = '#0e0f13';

  const noteName = (m) => {
    const r = Math.round(m);
    return NOTE_NAMES[((r % 12) + 12) % 12] + (Math.floor(r / 12) - 1);
  };

  // n well-separated colors for instruments (golden-angle hues)
  function instColor(i) {
    const h = (i * 137.508 + 20) % 360, sat = 0.7, l = 0.62;
    const k = (n) => (n + h / 30) % 12, a = sat * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
    return '#' + [f(0), f(8), f(4)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  const srcLabel = (src) => src.toString(16).toUpperCase().padStart(2, '0');

  // Units the roll and the panel switch between: single instruments ('sample'),
  // or groups of similar instruments ('inst', grouped by js/timbre.js).
  // Each unit: { key, members: [src], label, title }
  function unitsOf(data, mode) {
    if (!data) return [];
    const lang = global.I18N ? global.I18N.lang : '';
    const manual = data.manual || [];
    const ck = mode + ':' + data.version + ':' + lang + ':' + JSON.stringify(manual);
    if (data.unitCache && data.unitCache.key === ck) return data.unitCache.units;
    const insts = data.instruments();
    let units;
    if (mode === 'inst') {
      let groups = global.Timbre ? global.Timbre.cluster(insts, data.feat || {}, { env: data.env, range: (s) => rawRange(data, s) }) : insts.map((s) => [s]);
      groups = applyMerges(groups, manual, insts);
      units = groups.map((m, i) => ({ key: 'g' + m[0], members: m, label: tr('楽器{n}', { n: i + 1 }), title: tr('音色：') + m.map(srcLabel).join(', ') }));
    } else {
      units = insts.map((s) => ({ key: 's' + s, members: [s], label: srcLabel(s), title: '' }));
    }
    data.unitCache = { key: ck, units };
    return units;
  }

  // Merges the user made by hand (arrays of src): every group holding one of the srcs becomes one
  function applyMerges(groups, manual, order) {
    const pos = new Map(order.map((s, i) => [s, i]));
    for (const set of manual) {
      const hit = groups.filter((g) => g.some((s) => set.includes(s)));
      if (hit.length < 2) continue;
      const merged = [...new Set(hit.flat())].sort((a, b) => pos.get(a) - pos.get(b));
      groups = groups.filter((g) => !hit.includes(g)).concat([merged]);
    }
    return groups.sort((g, h) => pos.get(g[0]) - pos.get(h[0]));
  }

  // Notes an instrument actually plays (2% trimmed at each end, no padding), or null if unpitched
  function rawRange(data, src) {
    const st = data.srcStats && data.srcStats.get(src);
    if (!st || !st.hist) return null;
    const h = st.hist;
    let total = 0;
    for (let m = 0; m < 128; m++) total += h[m];
    const cut = total * 0.02;
    let lo = 0, hi = 127, acc = 0;
    while (lo < 127 && acc + h[lo] <= cut) acc += h[lo++];
    acc = 0;
    while (hi > lo && acc + h[hi] <= cut) acc += h[hi--];
    return { lo, hi };
  }

  // Note range of a unit (all its instruments together), or null if unpitched
  function unitRange(data, unit) {
    if (!data.srcRange) return null;
    if (unit.members.length === 1) return data.srcRange(unit.members[0]);
    if (unit.range !== undefined) return unit.range;
    let lo = 127, hi = 0;
    for (const s of unit.members) { const r = data.srcRange(s); if (r) { lo = Math.min(lo, r.lo); hi = Math.max(hi, r.hi); } }
    unit.range = lo <= hi ? { lo, hi } : null;
    return unit.range;
  }

  function hexA(color, a) {
    const n = parseInt(color.slice(1), 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
  }

  // ---------- data ----------
  class RollData {
    constructor() {
      this.data = new Uint8Array(FRAME_BYTES * 6000);
      this.count = 0;
      this.base = {};      // srcn -> base Hz at pitch $1000 (0 = unpitched)
      this.feat = {};      // srcn -> timbre features (for grouping into instruments)
      this.version = 0;
      this.min = Infinity;
      this.max = -Infinity;
      this.srcStats = new Map(); // src -> { first frame, frames sounding }
      this.env = new Map();      // src -> Map(envelope setting -> key-ons)
      this.used = 0;       // bitmask of channels that ever sound
    }

    append(roll) {
      for (const s of roll.samples) { this.base[s.srcn] = s.baseHz; if (s.feat) this.feat[s.srcn] = s.feat; }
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
        for (let v = 0; v < 8; v++) {
          if (!this.level(f, v)) continue;
          this.used |= 1 << v;
          const m = this.midi(f, v);
          this.noteSrc(this.srcn(f, v), f, m);
          if (m === null) continue;
          if (m < this.min) this.min = m;
          if (m > this.max) this.max = m;
        }
      }
      this.version++;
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

    level(f, v) { return this.data[f * FRAME_BYTES + v * 5 + 3]; }
    flags(f, v) { return this.data[f * FRAME_BYTES + v * 5 + 4]; }
    srcn(f, v) { return this.data[f * FRAME_BYTES + v * 5 + 2]; }
    // MIDI note number (fractional) or null for noise / unpitched samples
    midi(f, v) {
      const o = f * FRAME_BYTES + v * 5, d = this.data;
      if (d[o + 4] & FLAG_NOISE) return null;
      const base = this.base[d[o + 2]];
      const pitch = d[o] | (d[o + 1] << 8);
      if (!base || !pitch) return null;
      return 69 + 12 * Math.log2((base * pitch) / 4096 / 440);
    }

    range() {
      if (this.min > this.max) return { lo: 48, hi: 84 };
      let lo = Math.floor(this.min) - 2, hi = Math.ceil(this.max) + 2;
      if (hi - lo < 24) { const c = (hi + lo) / 2; lo = Math.floor(c - 12); hi = lo + 24; }
      return { lo: Math.max(0, lo), hi: Math.min(127, hi) };
    }
  }

  // ---------- view ----------
  class PianoRoll {
    // opts: { voices, colors, frameSec, laneHeight, percRow } (defaults: the SNES S-DSP)
    // data must provide count, version, range(), level(f,v), flags(f,v), srcn(f,v), midi(f,v)
    constructor(axis, canvas, overlay, tip, opts = {}) {
      this.voices = opts.voices || 8;
      this.colors = opts.colors || COLORS;
      this.frameSec = opts.frameSec || FRAME / 32000;
      this.laneH = opts.laneHeight || 56;
      this.percRow = opts.percRow || 4;           // px per channel in the percussion strip (mix view)
      this.percH = this.percRow * this.voices + 6;
      this.axis = axis;
      this.canvas = canvas;
      this.overlay = overlay;
      this.tip = tip;
      this.ctx = canvas.getContext('2d');
      this.mode = 'mix';
      this.group = 'channel';   // 'channel' | 'sample' (by instrument) | 'inst' (by group of similar instruments)
      this.legendEl = opts.legend || null;
      this.srcOn = null;        // optional (src) => bool: dim notes of instruments that are OFF
      this.srcOnKey = '';
      this.renderKey = '';
      this.view = { t0: 0, t1: 1 };
      this.data = null;
      this.onSeek = null;
      window.addEventListener('resize', () => this.layout());
      canvas.addEventListener('mousemove', (e) => this.hover(e));
      canvas.addEventListener('mouseleave', () => { this.tip.hidden = true; });
      canvas.addEventListener('click', (e) => {
        if (!this.onSeek) return;
        const x = e.offsetX;
        this.onSeek(this.view.t0 + (x / this.width) * (this.view.t1 - this.view.t0));
      });
      this.layout();
    }

    setMode(mode) { this.mode = mode; this.layout(); }
    setGroup(group) { this.group = group; this.layout(); }

    insts() { return this.group !== 'channel' && this.data ? unitsOf(this.data, this.group) : null; }
    laneCount() { const i = this.insts(); return i ? Math.max(1, i.length) : this.voices; }
    // fitHeight: optional () => px for the overlaid view (the page sizes it to fit the screen)
    wantHeight() { return this.mode === 'mix' ? (this.fitHeight ? this.fitHeight() : MIX_HEIGHT) : this.laneH * this.laneCount(); }

    layout() {
      const w = Math.max(100, Math.floor(this.canvas.parentElement.clientWidth));
      const h = this.wantHeight();
      for (const c of [this.canvas, this.overlay]) { c.width = w; c.height = h; c.style.height = h + 'px'; }
      this.axis.width = 44; this.axis.height = h; this.axis.style.height = h + 'px';
      this.width = w; this.height = h;
      this.renderKey = '';
    }

    // Note range of a lane: in instrument lanes each instrument gets its own range
    laneRange(lane, insts) {
      if (insts && this.mode === 'lanes' && lane !== null && insts[lane] !== undefined) {
        const r = unitRange(this.data, insts[lane]);
        if (r) return r;
      }
      return this.range;
    }

    // y position (center) of a note in the plot area [top, top + plotH]
    geometry(lo, hi, lane) {
      const PERC_H = this.percH, LANE_HEIGHT = this.laneH;
      if (this.mode === 'mix') {
        const plotH = this.height - PERC_H;
        return { top: 0, plotH, noteH: Math.max(2, plotH / (hi - lo + 1) - 1), percTop: plotH + 4 };
      }
      const pad = LANE_HEIGHT < 40 ? 2 : 3;
      const top = lane * LANE_HEIGHT + pad, plotH = LANE_HEIGHT - pad - (LANE_HEIGHT < 40 ? 5 : 7);
      return { top, plotH, noteH: Math.max(1.5, plotH / (hi - lo + 1)), percTop: top + plotH + 1 };
    }

    // data: RollData, enabled: bool per voice, t0/t1: visible time range (s)
    render(data, enabled, t0, t1) {
      const V = this.voices, FRAME_SEC = this.frameSec, PERC_ROW = this.percRow, PERC_H = this.percH, LANE_HEIGHT = this.laneH;
      this.data = data;
      this.view = { t0, t1 };
      const key = [data.version, enabled.join(), this.srcOnKey, this.mode, this.group, t0.toFixed(3), t1.toFixed(3), this.width].join('|');
      if (key === this.renderKey) return;
      if (this.wantHeight() !== this.height) this.layout(); // instrument lanes grow as the song is scanned
      this.renderKey = key;
      const insts = this.insts();
      const instIdx = insts ? new Map(insts.flatMap((u, i) => u.members.map((src) => [src, i]))) : null;
      const instColors = insts ? insts.map((_, i) => instColor(i)) : null;
      this.renderLegend(insts, instColors);

      const ctx = this.ctx, w = this.width, h = this.height;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, w, h);
      const { lo, hi } = data.range();
      this.range = { lo, hi };
      const lanes = this.mode === 'mix' ? [null] : [...Array(this.laneCount()).keys()];

      // background: black-key rows + C lines
      for (const lane of lanes) {
        const { lo, hi } = this.laneRange(lane, insts);
        const g = this.geometry(lo, hi, lane ?? 0);
        const rowH = g.plotH / (hi - lo + 1);
        for (let m = lo; m <= hi; m++) {
          const y = g.top + (hi - m) * rowH;
          const pc = ((m % 12) + 12) % 12;
          if ([1, 3, 6, 8, 10].includes(pc) && rowH >= 3) {
            ctx.fillStyle = 'rgba(255,255,255,.025)';
            ctx.fillRect(0, y, w, rowH);
          }
          if (pc === 0) {
            ctx.fillStyle = 'rgba(255,255,255,.09)';
            ctx.fillRect(0, Math.round(y + rowH) - 1, w, 1);
          }
        }
        if (lane !== null && lane > 0) {
          ctx.fillStyle = 'rgba(255,255,255,.18)';
          ctx.fillRect(0, lane * LANE_HEIGHT, w, 1);
        }
      }
      if (this.mode === 'mix') {
        ctx.fillStyle = 'rgba(255,255,255,.12)';
        ctx.fillRect(0, h - PERC_H, w, 1);
      }

      const f0 = t0 / FRAME_SEC, f1 = t1 / FRAME_SEC;
      const pxPerFrame = w / (f1 - f0);
      const fStart = Math.max(0, Math.floor(f0)), fEnd = Math.min(data.count, Math.ceil(f1) + 1);

      for (let v = 0; v < V; v++) {
        const chDim = enabled[v] ? 1 : 0.18;
        let run = null;
        const flush = (fe) => {
          // which lane / color: the channel, or the instrument it is playing
          let lane = v, color = this.colors[v];
          if (insts) {
            const i = instIdx.get(run.src);
            if (i === undefined) {
              if (this.mode !== 'mix') { run = null; return; }
              color = '#8c90a0';
            } else { lane = i; color = instColors[i]; }
          }
          const { lo, hi } = this.laneRange(this.mode === 'mix' ? null : lane, insts);
          const g = this.geometry(lo, hi, this.mode === 'mix' ? 0 : lane);
          const rowH = g.plotH / (hi - lo + 1);
          const dim = insts && this.srcOn ? (this.srcOn(run.src) ? 1 : 0.18) : chDim;
          const x = (run.f - f0) * pxPerFrame;
          const wid = Math.max(1, (fe - run.f) * pxPerFrame - (pxPerFrame > 3 ? 1 : 0));
          const a = (0.35 + 0.65 * Math.sqrt(run.lv / 255)) * dim;
          ctx.fillStyle = hexA(color, a);
          let y, hh;
          if (run.m === null) {
            y = this.mode === 'mix' ? g.percTop + v * PERC_ROW : g.percTop;
            hh = this.mode === 'mix' ? Math.max(1, PERC_ROW - 1) : (LANE_HEIGHT < 40 ? 3 : 4);
          } else {
            y = g.top + (hi - run.m) * rowH + (rowH - g.noteH) / 2;
            hh = g.noteH;
          }
          ctx.fillRect(x, y, wid, hh);
          if (run.kon && wid >= 3) {
            ctx.fillStyle = `rgba(255,255,255,${(0.7 * dim).toFixed(3)})`;
            ctx.fillRect(x, y, Math.min(2, wid), hh);
          }
          run = null;
        };
        for (let f = fStart; f < fEnd; f++) {
          const lv = data.level(f, v);
          const kon = data.flags(f, v) & FLAG_KON;
          const m = lv ? data.midi(f, v) : null;
          const src = insts && lv ? data.srcn(f, v) : 0;
          if (run && (!lv || kon || (m === null) !== (run.m === null) || src !== run.src ||
            (m !== null && Math.abs(m - run.m) > 0.35))) flush(f);
          if (!lv) continue;
          if (!run) run = { f, m: m === null ? null : Math.round(m * 4) / 4, lv, kon, src };
          else if (lv > run.lv) run.lv = lv;
        }
        if (run) flush(fEnd);
      }
      this.drawAxis(lo, hi, insts, instColors);
    }

    // Color key for the instrument view
    renderLegend(insts, colors) {
      const el = this.legendEl;
      if (!el) return;
      el.hidden = !insts;
      if (!insts) return;
      // once the scan is complete: instruments that were started but never sounded
      const sounding = new Set(insts.flatMap((u) => u.members));
      const silent = this.data.complete && this.group === 'sample'
        ? [...new Set([...Object.keys(this.data.base).map(Number), ...this.data.srcStats.keys()])].filter((src) => !sounding.has(src)).sort((x, y) => x - y)
        : [];
      const sig = this.group + '|' + insts.map((u) => u.key + ':' + u.members.length).join(',') + '|' + silent.join(',');
      if (el.dataset.sig === sig && el.dataset.lang === (window.I18N && window.I18N.lang)) return;
      el.dataset.sig = sig;
      el.dataset.lang = window.I18N && window.I18N.lang;
      el.innerHTML = '';
      const head = document.createElement('span');
      head.className = 'legendHead';
      head.textContent = !insts.length ? tr('音色を集計中…')
        : this.group === 'inst' ? tr('楽器（{n} 種類・音色 {m} 種類）', { n: insts.length, m: sounding.size }) : tr('音色（{n} 種類）', { n: insts.length });
      el.appendChild(head);
      insts.forEach((u, i) => {
        const chip = document.createElement('span');
        chip.className = 'instChip';
        chip.style.setProperty('--c', colors[i]);
        chip.textContent = u.label + (this.group === 'inst' ? '：' + u.members.map(srcLabel).join(' ') : '');
        if (u.title) chip.title = u.title;
        el.appendChild(chip);
      });
      if (silent.length) {
        const sh = document.createElement('span');
        sh.className = 'legendHead';
        sh.textContent = tr('鳴らない音色：');
        el.appendChild(sh);
        for (const src of silent) {
          const chip = document.createElement('span');
          chip.className = 'instChip silent';
          chip.title = tr('この曲では一度も鳴りません');
          chip.textContent = srcLabel(src);
          el.appendChild(chip);
        }
      }
    }

    drawAxis(lo, hi, insts, instColors) {
      const a = this.axis.getContext('2d');
      const h = this.height, PERC_H = this.percH, LANE_HEIGHT = this.laneH;
      a.clearRect(0, 0, 44, h);
      a.textBaseline = 'middle';
      if (this.mode === 'mix') {
        const g = this.geometry(lo, hi, 0);
        const rowH = g.plotH / (hi - lo + 1);
        a.font = '11px system-ui, sans-serif';
        a.fillStyle = '#8c90a0';
        for (let m = lo; m <= hi; m++) {
          if (((m % 12) + 12) % 12 !== 0) continue;
          a.fillText(noteName(m), 6, g.top + (hi - m) * rowH + rowH / 2);
        }
        a.font = '10px system-ui, sans-serif';
        a.fillText(tr('打楽器'), 4, h - PERC_H / 2);
      } else {
        a.font = `bold ${LANE_HEIGHT < 40 ? 11 : 13}px system-ui, sans-serif`;
        const n = this.laneCount();
        if (insts) a.font = `bold ${LANE_HEIGHT < 40 ? 10 : 12}px system-ui, sans-serif`;
        for (let c = 0; c < n; c++) {
          a.fillStyle = insts ? (instColors[c] || '#8c90a0') : this.colors[c];
          const label = insts ? (insts[c] === undefined ? '' : insts[c].label) : String(c + 1);
          const r = insts && insts[c] !== undefined ? unitRange(this.data, insts[c]) : null;
          if (r && LANE_HEIGHT >= 24) {
            // instrument id, and the note range shown in this lane underneath
            a.fillText(label, 4, c * LANE_HEIGHT + LANE_HEIGHT / 2 - 5);
            const font = a.font;
            a.font = '9px system-ui, sans-serif';
            a.fillStyle = '#8c90a0';
            a.fillText(noteName(r.lo) + '–' + noteName(r.hi), 4, c * LANE_HEIGHT + LANE_HEIGHT / 2 + 6);
            a.font = font;
          } else {
            a.fillText(label, insts ? 4 : 18, c * LANE_HEIGHT + LANE_HEIGHT / 2);
          }
          if (c > 0) { a.fillStyle = 'rgba(255,255,255,.18)'; a.fillRect(0, c * LANE_HEIGHT, 44, 1); }
        }
      }
    }

    // Playhead + loop marker (cheap; redrawn every animation frame)
    drawOverlay(playSec, loop) {
      const o = this.overlay.getContext('2d');
      const { t0, t1 } = this.view, w = this.width, h = this.height;
      o.clearRect(0, 0, w, h);
      const xOf = (s) => ((s - t0) / (t1 - t0)) * w;
      if (loop) {
        const x = Math.round(xOf(loop.start)) + 0.5;
        if (x >= 0 && x <= w) {
          o.strokeStyle = 'rgba(240,184,76,.8)';
          o.setLineDash([4, 4]);
          o.beginPath(); o.moveTo(x, 0); o.lineTo(x, h); o.stroke();
          o.setLineDash([]);
          o.fillStyle = 'rgba(240,184,76,.9)';
          o.font = '11px system-ui, sans-serif';
          o.fillText(tr('ループ'), x + 4, 12);
        }
      }
      const px = Math.round(xOf(playSec)) + 0.5;
      if (px >= 0 && px <= w) {
        o.strokeStyle = 'rgba(255,255,255,.9)';
        o.beginPath(); o.moveTo(px, 0); o.lineTo(px, h); o.stroke();
      }
    }

    hover(e) {
      const data = this.data;
      if (!data || !this.range) return;
      const { t0, t1 } = this.view;
      const FRAME_SEC = this.frameSec, PERC_ROW = this.percRow, LANE_HEIGHT = this.laneH, V = this.voices;
      const x = e.offsetX, y = e.offsetY;
      const sec = t0 + (x / this.width) * (t1 - t0);
      const f = Math.floor(sec / FRAME_SEC);
      let text = fmtTime(sec);
      if (f >= 0 && f < data.count) {
        let lane = 0, g;
        const insts = this.insts();
        if (this.mode === 'lanes') lane = Math.min(this.laneCount() - 1, Math.floor(y / LANE_HEIGHT));
        const { lo, hi } = this.laneRange(this.mode === 'lanes' ? lane : null, insts);
        g = this.geometry(lo, hi, lane);
        const rowH = g.plotH / (hi - lo + 1);
        const inPerc = y >= g.percTop - 1;
        const mAt = hi - (y - g.top) / rowH + 0.5;
        let best = -1, bestD = Infinity;
        let voices = this.mode === 'lanes' ? [lane] : [...Array(V).keys()];
        if (this.mode === 'lanes' && insts && insts[lane]) {
          const members = new Set(insts[lane].members);
          voices = [...Array(V).keys()].filter((v) => data.level(f, v) && members.has(data.srcn(f, v)));
        }
        for (const v of voices) {
          if (!data.level(f, v)) continue;
          const m = data.midi(f, v);
          if (inPerc) {
            if (m === null && (this.mode === 'lanes' || Math.floor((y - g.percTop) / PERC_ROW) === v)) { best = v; break; }
          } else if (m !== null && Math.abs(m - mAt) < bestD) { bestD = Math.abs(m - mAt); best = v; }
        }
        if (best >= 0 && (inPerc || bestD < 1)) {
          const m = data.midi(f, best);
          const src = data.srcn(f, best).toString(16).toUpperCase().padStart(2, '0');
          const noise = data.flags(f, best) & FLAG_NOISE;
          text += `  ch${best + 1}  ${m === null ? tr(noise ? 'ノイズ' : '音程なし') : noteName(m)}  ${tr('音色 {src}', { src })}`;
          if (insts && this.group === 'inst') {
            const u = insts.find((x) => x.members.includes(data.srcn(f, best)));
            if (u) text += `（${u.label}）`;
          }
        } else if (!inPerc) {
          text += `  ${noteName(mAt)}`;
        }
      }
      this.tip.textContent = text;
      this.tip.hidden = false;
      const tw = this.tip.offsetWidth;
      this.tip.style.left = Math.min(this.width - tw - 4, x + 12) + 'px';
      this.tip.style.top = Math.max(0, y - 28) + 'px';
    }
  }

  function fmtTime(sec) {
    sec = Math.max(0, sec);
    const m = Math.floor(sec / 60), s = sec - m * 60;
    return `${m}:${s.toFixed(1).padStart(4, '0')}`;
  }

  global.SPCRoll = { RollData, PianoRoll, instColor, unitsOf, rawRange };
})(window);
