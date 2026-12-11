// Per-channel FFT spectrogram (scrolling, log-frequency axis)
(function (global) {
  'use strict';

  const COLORS = ['#ff5d5d', '#ffa94d', '#ffe14d', '#6ee26e', '#4dd8e8', '#5d8bff', '#b26bff', '#ff6bcb'];
  const RGB = COLORS.map((c) => [1, 3, 5].map((i) => parseInt(c.substr(i, 2), 16)));
  const F_MIN = 32.703; // C1
  const OCTAVES = 7;    // C1 .. C8
  const COL_RATE = 30;  // columns per second
  const COL_W = 2;      // pixels per column
  const MIX_HEIGHT = 360;
  const DB_RANGE = 54;

  class FFT {
    constructor(n) {
      this.n = n;
      const bits = Math.log2(n);
      this.rev = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
        this.rev[i] = r;
      }
      this.cos = new Float32Array(n / 2);
      this.sin = new Float32Array(n / 2);
      for (let i = 0; i < n / 2; i++) {
        this.cos[i] = Math.cos((2 * Math.PI * i) / n);
        this.sin[i] = Math.sin((2 * Math.PI * i) / n);
      }
      this.win = new Float32Array(n);
      for (let i = 0; i < n; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      this.re = new Float32Array(n);
      this.im = new Float32Array(n);
    }

    // Reads `n` samples from an Int16 ring buffer ending at `end`; writes normalized magnitudes (n/2).
    // Returns false if the window is silent.
    magnitudes(ring, end, out) {
      const n = this.n, re = this.re, im = this.im, rev = this.rev, win = this.win;
      const mask = ring.length - 1;
      const start = end - n;
      let peak = 0;
      for (let j = 0; j < n; j++) {
        const s = ring[(start + j) & mask];
        if (s > peak) peak = s; else if (-s > peak) peak = -s;
        const k = rev[j];
        re[k] = s * win[j];
        im[k] = 0;
      }
      if (peak < 8) return false;
      const cos = this.cos, sin = this.sin;
      for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1, step = n / size;
        for (let i = 0; i < n; i += size) {
          for (let j = 0, k = 0; j < half; j++, k += step) {
            const a = i + j, b = a + half;
            const c = cos[k], s = sin[k];
            const tr = re[b] * c + im[b] * s;
            const ti = im[b] * c - re[b] * s;
            re[b] = re[a] - tr; im[b] = im[a] - ti;
            re[a] += tr; im[a] += ti;
          }
        }
      }
      const norm = 1 / (32768 * n / 4); // full-scale sine -> 1.0
      for (let k = 0; k < n / 2; k++) out[k] = Math.sqrt(re[k] * re[k] + im[k] * im[k]) * norm;
      return true;
    }
  }

  // Maps FFT bins onto `rows` log-spaced rows (row 0 = lowest pitch)
  function buildRowMap(rows, n, sampleRate) {
    const binHz = sampleRate / n;
    const lo = new Int32Array(rows), hi = new Int32Array(rows), pos = new Float32Array(rows);
    const freq = (r) => F_MIN * Math.pow(2, (r / rows) * OCTAVES);
    for (let r = 0; r < rows; r++) {
      const a = freq(r - 0.5) / binHz, b = freq(r + 0.5) / binHz;
      lo[r] = Math.ceil(a); hi[r] = Math.floor(b);
      pos[r] = freq(r) / binHz;
    }
    return { lo, hi, pos };
  }

  function sampleRows(mag, map, rows, out) {
    for (let r = 0; r < rows; r++) {
      let m;
      if (map.hi[r] >= map.lo[r]) {
        m = 0;
        for (let k = map.lo[r]; k <= map.hi[r]; k++) if (mag[k] > m) m = mag[k];
      } else {
        const p = map.pos[r], k = Math.floor(p), f = p - k;
        m = mag[k] * (1 - f) + mag[k + 1] * f;
      }
      const db = 20 * Math.log10(m + 1e-9);
      const v = (db + DB_RANGE) / DB_RANGE;
      out[r] = v <= 0 ? 0 : v >= 1 ? 1 : v * v;
    }
  }

  class Spectrogram {
    // opts: { voices, colors, sampleRate, laneHeight } (defaults: the SNES S-DSP)
    constructor(axis, canvas, overlay, opts = {}) {
      this.voices = opts.voices || 8;
      this.colors = opts.colors || COLORS;
      this.rgb = this.colors.map((c) => [1, 3, 5].map((i) => parseInt(c.substr(i, 2), 16)));
      this.sampleRate = opts.sampleRate || 32000;
      this.laneHeight = opts.laneHeight || 56;
      this.axis = axis;
      this.canvas = canvas;
      this.overlay = overlay;
      this.ctx = canvas.getContext('2d');
      this.col = document.createElement('canvas');
      this.col.width = 1;
      this.colCtx = this.col.getContext('2d');
      this.mode = 'mix';
      this.setFFTSize(4096);
      this.lastPos = null;
      window.addEventListener('resize', () => this.layout());
      this.layout();
    }

    setFFTSize(n) {
      this.fft = new FFT(n);
      this.mag = new Float32Array(n / 2 + 1);
      this.maps = {};
    }

    setMode(mode) {
      this.mode = mode;
      this.layout();
    }

    layout() {
      const w = Math.max(100, Math.floor(this.canvas.parentElement.clientWidth));
      const LANE_HEIGHT = this.laneHeight;
      const h = this.mode === 'mix' ? (this.fitHeight ? this.fitHeight() : MIX_HEIGHT) : LANE_HEIGHT * this.voices;
      for (const c of [this.canvas, this.overlay]) {
        c.width = w; c.height = h; c.style.height = h + 'px';
      }
      this.axis.width = 44; this.axis.height = h; this.axis.style.height = h + 'px';
      this.col.height = h;
      this.colImg = this.colCtx.createImageData(1, h);
      this.rowsMix = new Float32Array(h);
      this.rowsLane = new Float32Array(LANE_HEIGHT);
      this.width = w; this.height = h;
      this.ctx.fillStyle = '#0e0f13';
      this.ctx.fillRect(0, 0, w, h);
      this.lastPos = null;
      this.drawAxis();
    }

    getMap(rows) {
      if (!this.maps[rows]) this.maps[rows] = buildRowMap(rows, this.fft.n, this.sampleRate);
      return this.maps[rows];
    }

    reset() {
      this.ctx.fillStyle = '#0e0f13';
      this.ctx.fillRect(0, 0, this.width, this.height);
      this.lastPos = null;
    }

    drawAxis() {
      const a = this.axis.getContext('2d');
      const o = this.overlay.getContext('2d');
      const h = this.height, w = this.width, LANE_HEIGHT = this.laneHeight;
      a.clearRect(0, 0, 44, h);
      o.clearRect(0, 0, w, h);
      a.font = '11px system-ui, sans-serif';
      a.textBaseline = 'middle';
      if (this.mode === 'mix') {
        for (let oct = 0; oct <= OCTAVES; oct++) {
          const y = Math.round(h - (oct / OCTAVES) * h) + 0.5;
          a.fillStyle = '#8c90a0';
          a.fillText('C' + (oct + 1), 8, Math.min(h - 7, Math.max(7, y)));
          o.strokeStyle = 'rgba(255,255,255,.10)';
          o.beginPath(); o.moveTo(0, y); o.lineTo(w, y); o.stroke();
          // A (440Hz family) faint line
          const ya = Math.round(h - ((oct + 9 / 12) / OCTAVES) * h) + 0.5;
          if (oct < OCTAVES) {
            o.strokeStyle = 'rgba(255,255,255,.04)';
            o.beginPath(); o.moveTo(0, ya); o.lineTo(w, ya); o.stroke();
          }
        }
      } else {
        a.font = `bold ${LANE_HEIGHT < 40 ? 11 : 13}px system-ui, sans-serif`;
        for (let c = 0; c < this.voices; c++) {
          const y0 = c * LANE_HEIGHT;
          a.fillStyle = this.colors[c];
          a.fillText(String(c + 1), 18, y0 + LANE_HEIGHT / 2);
          if (c > 0) {
            o.strokeStyle = 'rgba(255,255,255,.18)';
            o.beginPath(); o.moveTo(0, y0 + 0.5); o.lineTo(w, y0 + 0.5); o.stroke();
            a.strokeStyle = 'rgba(255,255,255,.18)';
            a.beginPath(); a.moveTo(0, y0 + 0.5); a.lineTo(44, y0 + 0.5); a.stroke();
          }
        }
      }
    }

    // dsp: { viz: Int16Array ring per voice, vizPos }. pos: playback position (samples). enabled: bool per voice.
    update(dsp, pos, enabled) {
      const SAMPLE_RATE = this.sampleRate, LANE_HEIGHT = this.laneHeight, RGB = this.rgb, V = this.voices;
      const spc = SAMPLE_RATE / COL_RATE;
      if (this.lastPos === null || pos < this.lastPos - spc || pos - this.lastPos > SAMPLE_RATE * 30) {
        if (this.lastPos !== null) this.reset();
        this.lastPos = pos;
        return;
      }
      let cols = Math.floor((pos - this.lastPos) / spc);
      if (cols <= 0) return;
      this.lastPos += cols * spc;
      const maxCols = Math.ceil(this.width / COL_W);
      if (cols > maxCols) cols = maxCols;

      const n = this.fft.n;
      // Center the window on the playback position when the samples are already rendered
      const end = Math.max(Math.min(Math.round(pos) + n / 2, dsp.vizPos), n);
      if (dsp.vizPos - end > dsp.viz[0].length - n) return;

      const data = this.colImg.data;
      data.fill(0);
      const h = this.height;
      if (this.mode === 'mix') {
        const rows = h, map = this.getMap(rows), vals = this.rowsMix;
        const acc = new Float32Array(rows * 3);
        for (let c = 0; c < V; c++) {
          if (!this.fft.magnitudes(dsp.viz[c], end, this.mag)) continue;
          sampleRows(this.mag, map, rows, vals);
          const g = enabled[c] ? 1 : 0.15, [cr, cg, cb] = RGB[c];
          for (let r = 0; r < rows; r++) {
            const v = vals[r] * g;
            if (v === 0) continue;
            acc[r * 3] += cr * v; acc[r * 3 + 1] += cg * v; acc[r * 3 + 2] += cb * v;
          }
        }
        for (let r = 0; r < rows; r++) {
          const p = (h - 1 - r) * 4;
          data[p] = Math.min(255, acc[r * 3] + 14);
          data[p + 1] = Math.min(255, acc[r * 3 + 1] + 15);
          data[p + 2] = Math.min(255, acc[r * 3 + 2] + 19);
          data[p + 3] = 255;
        }
      } else {
        const rows = LANE_HEIGHT, map = this.getMap(rows), vals = this.rowsLane;
        for (let c = 0; c < V; c++) {
          const active = this.fft.magnitudes(dsp.viz[c], end, this.mag);
          if (active) sampleRows(this.mag, map, rows, vals); else vals.fill(0);
          const g = enabled[c] ? 1 : 0.25, [cr, cg, cb] = RGB[c];
          const base = (c + 1) * LANE_HEIGHT - 1;
          for (let r = 0; r < rows; r++) {
            const v = vals[r] * g, p = (base - r) * 4;
            data[p] = 14 + cr * v; data[p + 1] = 15 + cg * v; data[p + 2] = 19 + cb * v; data[p + 3] = 255;
          }
        }
      }
      this.colCtx.putImageData(this.colImg, 0, 0);

      const ctx = this.ctx, w = cols * COL_W;
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(this.canvas, -w, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.col, 0, 0, 1, h, this.width - w, 0, w, h);
    }
  }

  global.SPCViz = { Spectrogram, COLORS };
})(window);
