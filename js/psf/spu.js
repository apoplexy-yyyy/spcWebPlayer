// PlayStation SPU: 24 ADPCM voices, ADSR envelopes, pitch modulation, noise, reverb.
// Runs at 44.1 kHz, one call to sample() per output sample.
(function (global) {
  'use strict';

  const VOICES = 24;
  const VIZ_SIZE = 32768; // per-voice output history for the FFT view (power of two, ~0.7 s)
  const FILTERS = [[0, 0], [60, 0], [115, -52], [98, -55], [122, -60]];

  // 4-point interpolation weights (a Gaussian-like kernel; an approximation of the real table)
  const INTERP = new Float32Array(256 * 4);
  (function () {
    const sigma = 0.62;
    for (let i = 0; i < 256; i++) {
      const f = i / 256;
      let sum = 0;
      const w = [];
      for (let k = 0; k < 4; k++) { const d = k - 1 - f; const x = Math.exp(-(d * d) / (2 * sigma * sigma)); w.push(x); sum += x; }
      for (let k = 0; k < 4; k++) INTERP[i * 4 + k] = w[k] / sum;
    }
  })();

  const PH_OFF = 0, PH_ATTACK = 1, PH_DECAY = 2, PH_SUSTAIN = 3, PH_RELEASE = 4;

  function sat(x) { return x < -32768 ? -32768 : x > 32767 ? 32767 : x; }

  class Voice {
    constructor(i) {
      this.i = i; this.bit = 1 << i;
      this.volL = 0; this.volR = 0; this.pitch = 0;
      this.start = 0; this.repeat = 0; this.addr = 0;
      this.adsr1 = 0; this.adsr2 = 0;
      this.phase = PH_OFF; this.env = 0; this.envCnt = 0;
      this.counter = 0; this.idx = 0; this.flags = 0;
      this.src = 0;   // sample address >> 3 at the last key-on (the instrument this voice plays)
      this.buf = new Int16Array(28);
      this.h0 = 0; this.h1 = 0; this.h2 = 0; this.h3 = 0; // last 4 samples (h3 newest)
      this.old = 0; this.older = 0;
      this.out = 0;   // last output (after envelope) for pitch modulation
      this.level = 0; // meter
      this.sweepL = 0; this.sweepR = 0; this.curL = 0; this.curR = 0; this.sweepCntL = 0; this.sweepCntR = 0;
    }
  }

  class SPU {
    constructor() {
      this.ram = new Uint8Array(0x80000);
      this.ram16 = new Int16Array(this.ram.buffer);
      this.regs = new Uint16Array(0x200);
      this.v = [];
      for (let i = 0; i < VOICES; i++) this.v.push(new Voice(i));
      this.endx = 0; this.pmon = 0; this.non = 0; this.eon = 0;
      this.spucnt = 0; this.taddr = 0; this.irqAddr = 0; this.irqFlag = false;
      this.mainL = 0; this.mainR = 0; this.revL = 0; this.revR = 0;
      this.noise = 1; this.noiseTimer = 0;
      // reverb
      this.rbase = 0; this.rcur = 0; this.rphase = 0; this.rinL = 0; this.rinR = 0; this.routL = 0; this.routR = 0;
      this.muteMask = 0;
      this.gain = new Float32Array(VOICES).fill(1);
      this.instGain = null; // optional Map src -> gain (instrument ON/OFF); overrides the channel gain
      this.viz = null;    // optional Int16Array ring per voice (not part of saved state)
      this.vizPos = 0;    // samples generated so far (= ring write position)
      this.onKeyOn = null; // optional callback(voice, startAddr, samplePos) used by the song scanner
    }

    // ---------- registers ----------
    read16(off) {
      if (off < 0x180) {
        const v = this.v[off >> 4], reg = off & 0xf;
        if (reg === 0xc) return v.env;
        if (reg === 0xe) return (v.repeat >> 3) & 0xffff;
        return this.regs[off >> 1];
      }
      switch (off) {
        case 0x19c: return this.endx & 0xffff;
        case 0x19e: return (this.endx >>> 16) & 0xff;
        case 0x1a6: return (this.taddr >> 3) & 0xffff;
        case 0x1aa: return this.spucnt;
        case 0x1ae: return this.spucnt & 0x3f;
        case 0x1b8: return this.regs[0x180 >> 1];
        case 0x1ba: return this.regs[0x182 >> 1];
      }
      if (off >= 0x200) return 0;
      return this.regs[off >> 1];
    }

    write16(off, val) {
      val &= 0xffff;
      if (off < 0x200) this.regs[off >> 1] = val;
      if (off < 0x180) {
        const v = this.v[off >> 4];
        switch (off & 0xf) {
          case 0x0: v.volL = val; break;
          case 0x2: v.volR = val; break;
          case 0x4: v.pitch = val; break;
          case 0x6: v.start = val << 3; break;
          case 0x8: v.adsr1 = val; break;
          case 0xa: v.adsr2 = val; break;
          case 0xc: v.env = val & 0x7fff; break;
          case 0xe: v.repeat = val << 3; break;
        }
        return;
      }
      switch (off) {
        case 0x180: this.mainL = val; break;
        case 0x182: this.mainR = val; break;
        case 0x184: this.revL = val; break;
        case 0x186: this.revR = val; break;
        case 0x188: this.keyOn(val); break;
        case 0x18a: this.keyOn((val & 0xff) << 16); break;
        case 0x18c: this.keyOff(val); break;
        case 0x18e: this.keyOff((val & 0xff) << 16); break;
        case 0x190: this.pmon = (this.pmon & 0xff0000) | (val & 0xfffe); break;
        case 0x192: this.pmon = (this.pmon & 0xffff) | ((val & 0xff) << 16); break;
        case 0x194: this.non = (this.non & 0xff0000) | val; break;
        case 0x196: this.non = (this.non & 0xffff) | ((val & 0xff) << 16); break;
        case 0x198: this.eon = (this.eon & 0xff0000) | val; break;
        case 0x19a: this.eon = (this.eon & 0xffff) | ((val & 0xff) << 16); break;
        case 0x1a2: this.rbase = val << 3; this.rcur = this.rbase; break;
        case 0x1a4: this.irqAddr = val << 3; break;
        case 0x1a6: this.taddr = val << 3; break;
        case 0x1a8: // manual transfer FIFO
          this.ram16[(this.taddr & 0x7fffe) >> 1] = val;
          this.checkIrqAddr(this.taddr);
          this.taddr = (this.taddr + 2) & 0x7ffff;
          break;
        case 0x1aa: this.spucnt = val; if (!(val & 0x40)) this.irqFlag = false; break;
      }
    }

    checkIrqAddr(a) {
      if ((this.spucnt & 0x40) && (a & ~0xf) === (this.irqAddr & ~0xf)) this.irqFlag = true;
    }

    dmaWrite(ram16, idx, count) {
      const out = this.ram16;
      for (let i = 0; i < count; i++) {
        out[(this.taddr & 0x7fffe) >> 1] = ram16[(idx + i) & 0xfffff];
        this.taddr = (this.taddr + 2) & 0x7ffff;
      }
      this.checkIrqAddr(this.taddr);
    }

    dmaRead(ram16, idx, count) {
      for (let i = 0; i < count; i++) {
        ram16[(idx + i) & 0xfffff] = this.ram16[(this.taddr & 0x7fffe) >> 1];
        this.taddr = (this.taddr + 2) & 0x7ffff;
      }
    }

    keyOn(bits) {
      for (let i = 0; i < VOICES; i++) {
        if (!(bits & (1 << i))) continue;
        const v = this.v[i];
        v.addr = v.start;
        v.src = v.start >> 3;
        v.counter = 0; v.idx = 0;
        v.old = 0; v.older = 0; v.h0 = v.h1 = v.h2 = v.h3 = 0;
        v.phase = PH_ATTACK; v.env = 0; v.envCnt = 0;
        this.decode(v);
        this.endx &= ~(1 << i);
        if (this.onKeyOn) this.onKeyOn(i, v.start, this.vizPos);
      }
    }

    keyOff(bits) {
      for (let i = 0; i < VOICES; i++) {
        if (!(bits & (1 << i))) continue;
        const v = this.v[i];
        if (v.phase !== PH_OFF) { v.phase = PH_RELEASE; v.envCnt = 0; }
      }
    }

    // ---------- ADPCM ----------
    decode(v) {
      const ram = this.ram;
      const a = v.addr & 0x7fff0;
      const hdr = ram[a];
      let shift = hdr & 0xf; if (shift > 12) shift = 9;
      let filter = (hdr >> 4) & 7; if (filter > 4) filter = 4;
      const f0 = FILTERS[filter][0], f1 = FILTERS[filter][1];
      v.flags = ram[a + 1];
      if (v.flags & 4) v.repeat = a;
      this.checkIrqAddr(a);
      let old = v.old, older = v.older;
      const buf = v.buf;
      for (let i = 0; i < 28; i++) {
        const byte = ram[a + 2 + (i >> 1)];
        const nib = (i & 1) ? (byte >> 4) : (byte & 0xf);
        let s = ((nib << 28) >> 16) >> shift;
        s += (old * f0 + older * f1 + 32) >> 6;
        s = sat(s);
        buf[i] = s;
        older = old; old = s;
      }
      v.old = old; v.older = older;
    }

    nextBlock(v) {
      if (v.flags & 1) {
        this.endx |= v.bit;
        if (!(v.flags & 2) && !(this.non & v.bit)) { v.phase = PH_OFF; v.env = 0; }
        v.addr = v.repeat;
      } else {
        v.addr = (v.addr + 16) & 0x7ffff;
      }
      this.decode(v);
    }

    // ---------- envelope ----------
    envelope(v) {
      if (v.phase === PH_OFF) return;
      if (--v.envCnt > 0) return;
      const a1 = v.adsr1, a2 = v.adsr2;
      let shift, step, exp, dec;
      switch (v.phase) {
        case PH_ATTACK: exp = (a1 >> 15) & 1; shift = (a1 >> 10) & 0x1f; step = 7 - ((a1 >> 8) & 3); dec = 0; break;
        case PH_DECAY: exp = 1; shift = (a1 >> 4) & 0xf; step = -8; dec = 1; break;
        case PH_SUSTAIN:
          exp = (a2 >> 15) & 1; dec = (a2 >> 14) & 1; shift = (a2 >> 8) & 0x1f;
          step = dec ? -8 + ((a2 >> 6) & 3) : 7 - ((a2 >> 6) & 3);
          break;
        default: exp = (a2 >> 5) & 1; shift = a2 & 0x1f; step = -8; dec = 1;
      }
      let cycles = 1 << Math.max(0, shift - 11);
      let add = step << Math.max(0, 11 - shift);
      if (exp && !dec && v.env > 0x6000) cycles *= 4;
      if (exp && dec) add = (add * v.env) >> 15;
      v.envCnt = cycles;
      let e = v.env + add;
      if (e > 0x7fff) e = 0x7fff;
      if (e < 0) e = 0;
      v.env = e;
      if (v.phase === PH_ATTACK) {
        if (e >= 0x7fff) { v.phase = PH_DECAY; v.envCnt = 0; }
      } else if (v.phase === PH_DECAY) {
        const sl = Math.min(0x7fff, ((a1 & 0xf) + 1) * 0x800);
        if (e <= sl) { v.phase = PH_SUSTAIN; v.envCnt = 0; }
      } else if (v.phase === PH_RELEASE) {
        if (e <= 0) v.phase = PH_OFF;
      }
    }

    // Voice volume register -> current volume (fixed or sweep)
    volume(v, reg, right) {
      if (!(reg & 0x8000)) {
        const val = ((reg << 17) >> 16); // 15-bit signed, x2
        if (right) v.curR = val; else v.curL = val;
        return val;
      }
      // sweep mode
      const exp = (reg >> 14) & 1, dec = (reg >> 13) & 1, neg = (reg >> 12) & 1;
      const shift = (reg >> 2) & 0x1f, stepBits = reg & 3;
      let cur = right ? v.curR : v.curL;
      let cnt = right ? v.sweepCntR : v.sweepCntL;
      let level = Math.abs(cur) >> 1;
      if (--cnt <= 0) {
        const step = dec ? -8 + stepBits : 7 - stepBits;
        cnt = 1 << Math.max(0, shift - 11);
        let add = step << Math.max(0, 11 - shift);
        if (exp && !dec && level > 0x6000) cnt *= 4;
        if (exp && dec) add = (add * level) >> 15;
        level = Math.max(0, Math.min(0x7fff, level + add));
      }
      cur = (neg ? -level : level) * 2;
      if (right) { v.curR = cur; v.sweepCntR = cnt; } else { v.curL = cur; v.sweepCntL = cnt; }
      return cur;
    }

    // ---------- reverb ----------
    rAddr(off) {
      let a = this.rcur + off;
      const base = this.rbase, size = 0x80000 - base;
      if (size <= 0) return 0;
      a = ((a - base) % size + size) % size + base;
      return a & 0x7fffe;
    }
    rd(off) { return this.ram16[this.rAddr(off) >> 1]; }
    wr(off, val) { if (this.spucnt & 0x80) this.ram16[this.rAddr(off) >> 1] = sat(val); }

    reverb(inL, inR) {
      const g = this.regs;
      const R = (o) => g[(0x1c0 + o) >> 1];
      const S = (o) => (R(o) << 16) >> 16;
      const A = (o) => R(o) << 3;
      const mul = (a, b) => (a * b) >> 15;
      const dAPF1 = A(0x00), dAPF2 = A(0x02), vIIR = S(0x04), vCOMB1 = S(0x06), vCOMB2 = S(0x08), vCOMB3 = S(0x0a), vCOMB4 = S(0x0c),
        vWALL = S(0x0e), vAPF1 = S(0x10), vAPF2 = S(0x12), mLSAME = A(0x14), mRSAME = A(0x16), mLCOMB1 = A(0x18), mRCOMB1 = A(0x1a),
        mLCOMB2 = A(0x1c), mRCOMB2 = A(0x1e), dLSAME = A(0x20), dRSAME = A(0x22), mLDIFF = A(0x24), mRDIFF = A(0x26),
        mLCOMB3 = A(0x28), mRCOMB3 = A(0x2a), mLCOMB4 = A(0x2c), mRCOMB4 = A(0x2e), dLDIFF = A(0x30), dRDIFF = A(0x32),
        mLAPF1 = A(0x34), mRAPF1 = A(0x36), mLAPF2 = A(0x38), mRAPF2 = A(0x3a), vLIN = S(0x3c), vRIN = S(0x3e);
      const Lin = mul(vLIN, inL), Rin = mul(vRIN, inR);
      const rd = (o) => this.rd(o);
      const ls = rd(mLSAME - 2), rs = rd(mRSAME - 2), ld = rd(mLDIFF - 2), rdf = rd(mRDIFF - 2);
      this.wr(mLSAME, mul(sat(Lin + mul(rd(dLSAME), vWALL) - ls), vIIR) + ls);
      this.wr(mRSAME, mul(sat(Rin + mul(rd(dRSAME), vWALL) - rs), vIIR) + rs);
      this.wr(mLDIFF, mul(sat(Lin + mul(rd(dRDIFF), vWALL) - ld), vIIR) + ld);
      this.wr(mRDIFF, mul(sat(Rin + mul(rd(dLDIFF), vWALL) - rdf), vIIR) + rdf);
      let L = sat(mul(vCOMB1, rd(mLCOMB1)) + mul(vCOMB2, rd(mLCOMB2)) + mul(vCOMB3, rd(mLCOMB3)) + mul(vCOMB4, rd(mLCOMB4)));
      let Rr = sat(mul(vCOMB1, rd(mRCOMB1)) + mul(vCOMB2, rd(mRCOMB2)) + mul(vCOMB3, rd(mRCOMB3)) + mul(vCOMB4, rd(mRCOMB4)));
      let t = rd(mLAPF1 - dAPF1); L = sat(L - mul(vAPF1, t)); this.wr(mLAPF1, L); L = sat(mul(L, vAPF1) + t);
      t = rd(mRAPF1 - dAPF1); Rr = sat(Rr - mul(vAPF1, t)); this.wr(mRAPF1, Rr); Rr = sat(mul(Rr, vAPF1) + t);
      t = rd(mLAPF2 - dAPF2); L = sat(L - mul(vAPF2, t)); this.wr(mLAPF2, L); L = sat(mul(L, vAPF2) + t);
      t = rd(mRAPF2 - dAPF2); Rr = sat(Rr - mul(vAPF2, t)); this.wr(mRAPF2, Rr); Rr = sat(mul(Rr, vAPF2) + t);
      this.routL = mul(L, (this.revL << 16) >> 16);
      this.routR = mul(Rr, (this.revR << 16) >> 16);
      this.rcur = this.rAddr(2);
    }

    // ---------- mixing ----------
    sample(out) {
      // noise generator
      const nstep = 4 + ((this.spucnt >> 8) & 3), nshift = (this.spucnt >> 10) & 0xf;
      this.noiseTimer -= nstep;
      if (this.noiseTimer < 0) {
        const n = this.noise;
        const parity = ((n >> 15) ^ (n >> 12) ^ (n >> 11) ^ (n >> 10) ^ 1) & 1;
        this.noise = ((n << 1) | parity) & 0xffff;
        this.noiseTimer += 0x20000 >> nshift;
        if (this.noiseTimer < 0) this.noiseTimer += 0x20000 >> nshift;
      }
      const noiseVal = (this.noise << 16) >> 16;

      let dryL = 0, dryR = 0, revInL = 0, revInR = 0;
      let prevOut = 0;
      const viz = this.viz, vp = this.vizPos & (VIZ_SIZE - 1);
      this.vizPos++;
      for (let i = 0; i < VOICES; i++) {
        const v = this.v[i];
        if (v.phase === PH_OFF && v.env === 0) { if (viz) viz[i][vp] = 0; v.out = 0; prevOut = 0; this.volume(v, v.volL, false); this.volume(v, v.volR, true); continue; }
        // pitch
        let step = v.pitch > 0x4000 ? 0x4000 : v.pitch;
        if ((this.pmon & v.bit) && i > 0) {
          step = (step * (prevOut + 0x8000)) >> 15;
          if (step > 0x3fff) step = 0x3fff;
          if (step < 0) step = 0;
        }
        // interpolate
        const k = (v.counter >> 4) & 0xff;
        let s;
        if (this.non & v.bit) s = noiseVal;
        else s = (INTERP[k * 4] * v.h0 + INTERP[k * 4 + 1] * v.h1 + INTERP[k * 4 + 2] * v.h2 + INTERP[k * 4 + 3] * v.h3) | 0;
        // envelope
        this.envelope(v);
        s = (s * v.env) >> 15;
        v.out = s; prevOut = s;
        if (viz) viz[i][vp] = s;
        // advance
        v.counter += step;
        while (v.counter >= 0x1000) {
          v.counter -= 0x1000;
          v.h0 = v.h1; v.h1 = v.h2; v.h2 = v.h3;
          v.h3 = v.buf[v.idx];
          if (++v.idx >= 28) { v.idx = 0; this.nextBlock(v); }
        }
        const vl = this.volume(v, v.volL, false), vr = this.volume(v, v.volR, true);
        let g = this.gain[i];
        if (this.instGain) { const ig = this.instGain.get(v.src); if (ig !== undefined) g = ig; }
        if ((this.muteMask & v.bit) || g <= 0) { v.level = 0; continue; }
        let l = (s * vl) >> 15, r = (s * vr) >> 15;
        if (g !== 1) { l = (l * g) | 0; r = (r * g) | 0; }
        dryL += l; dryR += r;
        if (this.eon & v.bit) { revInL += l; revInR += r; }
        const lv = Math.max(Math.abs(l), Math.abs(r));
        if (lv > v.level) v.level = lv;
      }

      // reverb runs at 22.05 kHz
      this.rinL += revInL; this.rinR += revInR;
      if (this.rphase) {
        if (this.rbase) this.reverb(sat(this.rinL >> 1), sat(this.rinR >> 1));
        this.rinL = 0; this.rinR = 0;
      }
      this.rphase ^= 1;

      const mvL = (this.mainL & 0x8000) ? 0x7fff : ((this.mainL << 17) >> 16);
      const mvR = (this.mainR & 0x8000) ? 0x7fff : ((this.mainR << 17) >> 16);
      let L = (sat(dryL) * mvL) >> 15, R = (sat(dryR) * mvR) >> 15;
      if (this.spucnt & 0x80) { L += this.routL; R += this.routR; }
      if (!(this.spucnt & 0x8000) || !(this.spucnt & 0x4000)) { L = 0; R = 0; }
      out[0] = sat(L); out[1] = sat(R);
    }
  }

  const api = { SPU, VOICES, VIZ_SIZE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.PSFSPU = api;
})(typeof window !== 'undefined' ? window : globalThis);
