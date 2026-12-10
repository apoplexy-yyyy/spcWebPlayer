// PlayStation (PS1) core for PSF playback: R3000A CPU, memory map, root counters,
// interrupts, DMA, and a high-level emulation (HLE) of the BIOS calls music rips use.
// No BIOS image is needed.
(function (global) {
  'use strict';

  const SPU = (typeof module !== 'undefined' && module.exports) ? require('./spu.js').SPU : global.PSFSPU.SPU;

  const CPU_HZ = 33868800;
  const SAMPLE_RATE = 44100;
  const CYCLES_PER_SAMPLE = CPU_HZ / SAMPLE_RATE; // 768
  const CPI = 2; // approximate cycles per instruction
  const MAGIC_RA = 0x80001000 | 0; // return address used for calls made from the HLE BIOS
  const KSTACK = 0x8000ff00 | 0;   // stack for interrupt handlers called by the HLE BIOS

  // event status / mode values used by the BIOS
  const EV_FREE = 0, EV_DISABLED = 0x1000, EV_ENABLED = 0x2000, EV_READY = 0x4000;
  const EV_MODE_CALL = 0x1000, EV_MODE_READY = 0x2000;

  class PSX {
    constructor() {
      this.ram = new Uint8Array(0x200000);
      this.ram16 = new Uint16Array(this.ram.buffer);
      this.ram32 = new Int32Array(this.ram.buffer);
      this.sp8 = new Uint8Array(0x400); // scratchpad
      this.sp32 = new Int32Array(this.sp8.buffer);
      this.r = new Int32Array(32);
      this.hi = 0; this.lo = 0;
      this.pc = 0; this.npc = 4; this.curPc = 0;
      this.branchNext = false; // the instruction at pc is in a branch delay slot
      this.sr = 0x10000000; this.cause = 0; this.epc = 0;
      this.istat = 0; this.imask = 0;
      this.cycles = 0;
      this.lastSync = 0;
      this.idle = false;
      this.pal = false;
      // root counters
      this.tval = new Int32Array(3); this.tmode = new Int32Array(3); this.ttarget = new Int32Array(3);
      this.tfrac = new Float64Array(3); this.tfired = new Uint8Array(3);
      this.vblankAcc = 0; this.hblankAcc = 0; this.gpuOdd = 0;
      // DMA
      this.dmaMadr = new Int32Array(7); this.dmaBcr = new Int32Array(7); this.dmaChcr = new Int32Array(7);
      this.dpcr = 0x07654321; this.dicr = 0;
      // HLE kernel state
      this.k = {
        events: [],                 // { cls, spec, mode, func, status }
        intrp: [[], [], [], []],    // SysEnqIntRP chains (struct addresses)
        jmpInt: 0,                  // HookEntryInt buffer
        saved: new Int32Array(34),  // registers saved at interrupt entry (+hi, lo)
        clearRCnt: [1, 1, 1, 1],
        heap: null,                 // { start, end, blocks: [[addr, size, used]] }
        kheap: 0x8000a000 | 0,
        rand: 0x24040001,
        unknown: {},
      };
      this.spu = new SPU();
    }

    // ---------- memory ----------
    read32(a) {
      const p = a & 0x1fffffff;
      if (p < 0x800000) return this.ram32[(p & 0x1fffff) >> 2];
      if (p >= 0x1f800000 && p < 0x1f800400) return this.sp32[(p & 0x3ff) >> 2];
      if (p >= 0x1f801000 && p < 0x1f803000) return this.ioRead(p & ~3, 4);
      return 0;
    }
    read16(a) {
      const p = a & 0x1fffffff;
      if (p < 0x800000) return this.ram16[(p & 0x1fffff) >> 1];
      if (p >= 0x1f800000 && p < 0x1f800400) return this.sp8[p & 0x3ff] | (this.sp8[(p + 1) & 0x3ff] << 8);
      if (p >= 0x1f801000 && p < 0x1f803000) return this.ioRead(p & ~1, 2) & 0xffff;
      return 0;
    }
    read8(a) {
      const p = a & 0x1fffffff;
      if (p < 0x800000) return this.ram[p & 0x1fffff];
      if (p >= 0x1f800000 && p < 0x1f800400) return this.sp8[p & 0x3ff];
      if (p >= 0x1f801000 && p < 0x1f803000) return (this.ioRead(p & ~1, 2) >> ((p & 1) * 8)) & 0xff;
      return 0;
    }
    write32(a, v) {
      if (this.sr & 0x10000) return; // cache isolated
      const p = a & 0x1fffffff;
      if (p < 0x800000) { this.ram32[(p & 0x1fffff) >> 2] = v; return; }
      if (p >= 0x1f800000 && p < 0x1f800400) { this.sp32[(p & 0x3ff) >> 2] = v; return; }
      if (p >= 0x1f801000 && p < 0x1f803000) this.ioWrite(p & ~3, v, 4);
    }
    write16(a, v) {
      if (this.sr & 0x10000) return;
      const p = a & 0x1fffffff;
      if (p < 0x800000) { this.ram16[(p & 0x1fffff) >> 1] = v; return; }
      if (p >= 0x1f800000 && p < 0x1f800400) { this.sp8[p & 0x3ff] = v; this.sp8[(p + 1) & 0x3ff] = v >> 8; return; }
      if (p >= 0x1f801000 && p < 0x1f803000) this.ioWrite(p & ~1, v & 0xffff, 2);
    }
    write8(a, v) {
      if (this.sr & 0x10000) return;
      const p = a & 0x1fffffff;
      if (p < 0x800000) { this.ram[p & 0x1fffff] = v; return; }
      if (p >= 0x1f800000 && p < 0x1f800400) { this.sp8[p & 0x3ff] = v; return; }
      if (p >= 0x1f801000 && p < 0x1f803000) this.ioWrite(p, v & 0xff, 1);
    }

    // ---------- I/O ----------
    ioRead(p, size) {
      if (p >= 0x1f801c00 && p < 0x1f802000) {
        const off = p - 0x1f801c00;
        if (size === 4) return this.spu.read16(off) | (this.spu.read16(off + 2) << 16);
        return this.spu.read16(off);
      }
      const w = p & ~3, sh = (p & 2) * 8;
      let v = 0;
      if (w === 0x1f801070) v = this.istat;
      else if (w === 0x1f801074) v = this.imask;
      else if (w >= 0x1f801080 && w < 0x1f8010f0) {
        const ch = (w - 0x1f801080) >> 4, reg = w & 0xf;
        v = reg === 0 ? this.dmaMadr[ch] : reg === 4 ? this.dmaBcr[ch] : reg === 8 ? this.dmaChcr[ch] : 0;
      } else if (w === 0x1f8010f0) v = this.dpcr;
      else if (w === 0x1f8010f4) v = this.dicr;
      else if (w >= 0x1f801100 && w < 0x1f801130) {
        this.syncTimers();
        const n = (w - 0x1f801100) >> 4, reg = w & 0xf;
        if (reg === 0) v = this.tval[n];
        else if (reg === 4) { v = this.tmode[n]; this.tmode[n] &= ~0x1800; }
        else if (reg === 8) v = this.ttarget[n];
      } else if (w === 0x1f801814) v = 0x1c000000 | (this.gpuOdd ? 0x80000000 : 0);
      else if (w === 0x1f801044) v = 0x5; // SIO: TX ready
      if (size === 4) return v;
      return (v >>> sh) & 0xffff;
    }

    ioWrite(p, v, size) {
      if (p >= 0x1f801c00 && p < 0x1f802000) {
        const off = (p - 0x1f801c00) & ~1;
        if (size === 4) { this.spu.write16(off, v & 0xffff); this.spu.write16(off + 2, (v >>> 16) & 0xffff); }
        else if (size === 2) this.spu.write16(off, v);
        else this.spu.write16(off, (p & 1) ? (v << 8) : v);
        this.afterSpuWrite();
        return;
      }
      const w = p & ~3;
      // widen 8/16-bit writes to the 32-bit register
      let val = v;
      if (size !== 4) {
        const sh = (p & 3) * 8;
        val = v << sh;
        if (w === 0x1f801070) { this.istat &= val | ~(((size === 2) ? 0xffff : 0xff) << sh); this.checkIrq(); return; }
      }
      if (w === 0x1f801070) { this.istat &= val; return; }
      if (w === 0x1f801074) { this.imask = val & 0x7ff; return; }
      if (w >= 0x1f801080 && w < 0x1f8010f0) {
        const ch = (w - 0x1f801080) >> 4, reg = w & 0xf;
        if (reg === 0) this.dmaMadr[ch] = val & 0xffffff;
        else if (reg === 4) this.dmaBcr[ch] = val;
        else if (reg === 8) { this.dmaChcr[ch] = val; if (val & 0x01000000) this.runDma(ch); }
        return;
      }
      if (w === 0x1f8010f0) { this.dpcr = val; return; }
      if (w === 0x1f8010f4) {
        const flags = (this.dicr & 0x7f000000) & ~(val & 0x7f000000);
        this.dicr = flags | (val & 0x00ff803f);
        this.updateDicr(false);
        return;
      }
      if (w >= 0x1f801100 && w < 0x1f801130) {
        this.syncTimers();
        const n = (w - 0x1f801100) >> 4, reg = w & 0xf;
        if (reg === 0) this.tval[n] = val & 0xffff;
        else if (reg === 4) { this.tmode[n] = (val & 0x3ff) | 0x400; this.tval[n] = 0; this.tfired[n] = 0; this.tfrac[n] = 0; }
        else if (reg === 8) this.ttarget[n] = val & 0xffff;
      }
      // GPU, CD-ROM, SIO, memory control: ignored
    }

    checkIrq() { /* interrupts are polled before every instruction */ }

    afterSpuWrite() {
      if (this.spu.irqFlag) { this.spu.irqFlag = false; this.istat |= 0x200; }
    }

    // ---------- DMA ----------
    runDma(ch) {
      const chcr = this.dmaChcr[ch];
      const mode = (chcr >> 9) & 3;
      const bcr = this.dmaBcr[ch];
      let words = mode === 0 ? ((bcr & 0xffff) || 0x10000) : (bcr & 0xffff) * ((bcr >>> 16) & 0xffff);
      let addr = this.dmaMadr[ch] & 0x1ffffc;
      if (ch === 4) {
        if (chcr & 1) this.spu.dmaWrite(this.ram16, addr >> 1, words * 2);
        else this.spu.dmaRead(this.ram16, addr >> 1, words * 2);
        if (mode === 1) this.dmaMadr[ch] = (addr + words * 4) & 0xffffff;
        this.afterSpuWrite();
      } else if (ch === 6) {
        // ordering table clear: a reverse linked list
        let a = addr;
        for (let i = 0; i < words; i++) {
          this.ram32[(a & 0x1ffffc) >> 2] = i === words - 1 ? 0xffffff : ((a - 4) & 0xffffff);
          a -= 4;
        }
      }
      this.dmaChcr[ch] = chcr & ~0x11000000;
      if (this.dicr & (1 << (16 + ch))) {
        this.dicr |= 1 << (24 + ch);
        this.updateDicr(true);
      }
    }

    updateDicr(raise) {
      const old = this.dicr >>> 31;
      const en = (this.dicr >> 16) & 0x7f, fl = (this.dicr >> 24) & 0x7f;
      const master = (this.dicr & 0x8000) || ((this.dicr & 0x800000) && (en & fl)) ? 1 : 0;
      this.dicr = (this.dicr & 0x7fffffff) | (master << 31);
      if (master && (!old || raise)) this.istat |= 0x8;
    }

    // ---------- timers / vblank ----------
    // Advance root counters and the vblank timer to the current cycle count.
    syncTimers() {
      const delta = this.cycles - this.lastSync;
      if (!(delta > 0)) return;
      this.lastSync = this.cycles;
      const lineCycles = this.pal ? 2157.0 : 2146.6;
      const frameCycles = CPU_HZ / (this.pal ? 50 : 60);
      for (let n = 0; n < 3; n++) {
        const mode = this.tmode[n];
        const src = (mode >> 8) & 3;
        let rate = 1;
        if (n === 0 && (src & 1)) rate = 1 / 5;          // dot clock (approx.)
        else if (n === 1 && (src & 1)) rate = 1 / lineCycles; // hblank
        else if (n === 2 && (src & 2)) rate = 1 / 8;
        if (n === 2 && (mode & 1) && (((mode >> 1) & 3) === 0 || ((mode >> 1) & 3) === 3)) continue; // stopped
        const acc = this.tfrac[n] + delta * rate;
        const ticks = Math.floor(acc);
        this.tfrac[n] = acc - ticks;
        if (ticks > 0) this.timerAdvance(n, ticks);
      }
      this.hblankAcc += delta;
      this.vblankAcc += delta;
      if (this.vblankAcc >= frameCycles) {
        this.vblankAcc -= frameCycles;
        this.istat |= 1;
        this.gpuOdd ^= 1;
      }
    }

    timerAdvance(n, ticks) {
      const mode = this.tmode[n];
      const target = this.ttarget[n];
      let v = this.tval[n] + ticks;
      let irq = false;
      if (mode & 0x8) { // reset at target
        const period = target + 1;
        if (this.tval[n] <= target && v >= target) {
          this.tmode[n] |= 0x800;
          if (mode & 0x10) irq = true;
        } else if (v - this.tval[n] >= period) {
          this.tmode[n] |= 0x800;
          if (mode & 0x10) irq = true;
        }
        if (v > target) v = period > 0 ? (v - target - 1) % period : 0;
      } else {
        if (this.tval[n] < target && v >= target) { this.tmode[n] |= 0x800; if (mode & 0x10) irq = true; }
        if (v > 0xffff) { this.tmode[n] |= 0x1000; if (mode & 0x20) irq = true; v &= 0xffff; }
      }
      this.tval[n] = v & 0xffff;
      if (irq && ((mode & 0x40) || !this.tfired[n])) {
        this.tfired[n] = 1;
        this.istat |= 0x10 << n;
      }
    }

    // ---------- CPU ----------
    exception(code, epc) {
      this.cause = (this.cause & ~0x8000007c) | (code << 2);
      this.epc = epc;
      this.sr = (this.sr & ~0x3f) | ((this.sr << 2) & 0x3f);
      this.pc = 0x80000080 | 0;
      this.npc = 0x80000084 | 0;
      this.branchNext = false;
    }

    rfe() { this.sr = (this.sr & ~0xf) | ((this.sr >> 2) & 0xf); }

    // Run until the cycle counter reaches `end`.
    run(end) {
      while (this.cycles < end) {
        if ((this.istat & this.imask) !== 0 && (this.sr & 0x401) === 0x401 && !this.branchNext) {
          this.exception(0, this.pc);
        }
        this.step();
        if (this.idle) { this.idle = false; if (this.cycles < end) this.cycles = end; }
      }
    }

    step() {
      const pc = this.pc;
      const pp = pc & 0x1fffffff;
      if (pp < 0x100) {
        if (pp === 0x80 || pp === 0xa0 || pp === 0xb0 || pp === 0xc0) { this.cycles += 20; this.hle(pp); return; }
      } else if (pp >= 0x1fc00000) {
        if (pp === 0x1fc00180) { this.cycles += 20; this.hle(0x80); return; }
        this.pc = this.r[31]; this.npc = (this.pc + 4) | 0; this.branchNext = false; return;
      }
      const op = pp < 0x800000 ? this.ram32[(pp & 0x1fffff) >> 2] : this.read32(pc);
      this.curPc = pc;
      this.pc = this.npc;
      this.npc = (this.npc + 4) | 0;
      this.branchNext = false;
      this.cycles += CPI;
      this.execute(op, pc);
      this.r[0] = 0;
    }

    branch(target) { this.npc = target | 0; this.branchNext = true; }

    execute(op, pc) {
      const r = this.r;
      const rs = (op >>> 21) & 31, rt = (op >>> 16) & 31;
      switch (op >>> 26) {
        case 0x00: { // SPECIAL
          const rd = (op >>> 11) & 31;
          switch (op & 63) {
            case 0x00: r[rd] = r[rt] << ((op >>> 6) & 31); break;
            case 0x02: r[rd] = r[rt] >>> ((op >>> 6) & 31); break;
            case 0x03: r[rd] = r[rt] >> ((op >>> 6) & 31); break;
            case 0x04: r[rd] = r[rt] << (r[rs] & 31); break;
            case 0x06: r[rd] = r[rt] >>> (r[rs] & 31); break;
            case 0x07: r[rd] = r[rt] >> (r[rs] & 31); break;
            case 0x08: this.branch(r[rs]); break; // JR
            case 0x09: { const t = r[rs]; r[rd] = pc + 8; this.branch(t); break; } // JALR
            case 0x0c: this.exception(8, pc); break; // SYSCALL
            case 0x0d: this.exception(9, pc); break; // BREAK
            case 0x10: r[rd] = this.hi; break;
            case 0x11: this.hi = r[rs]; break;
            case 0x12: r[rd] = this.lo; break;
            case 0x13: this.lo = r[rs]; break;
            case 0x18: this.mult(r[rs], r[rt], true); break;
            case 0x19: this.mult(r[rs], r[rt], false); break;
            case 0x1a: { // DIV
              const a = r[rs], b = r[rt];
              if (b === 0) { this.lo = a >= 0 ? -1 : 1; this.hi = a; }
              else if (a === -2147483648 && b === -1) { this.lo = a; this.hi = 0; }
              else { this.lo = (a / b) | 0; this.hi = (a % b) | 0; }
              break;
            }
            case 0x1b: { // DIVU
              const a = r[rs] >>> 0, b = r[rt] >>> 0;
              if (b === 0) { this.lo = -1; this.hi = a | 0; }
              else { this.lo = Math.floor(a / b) | 0; this.hi = (a % b) | 0; }
              break;
            }
            case 0x20: case 0x21: r[rd] = (r[rs] + r[rt]) | 0; break;
            case 0x22: case 0x23: r[rd] = (r[rs] - r[rt]) | 0; break;
            case 0x24: r[rd] = r[rs] & r[rt]; break;
            case 0x25: r[rd] = r[rs] | r[rt]; break;
            case 0x26: r[rd] = r[rs] ^ r[rt]; break;
            case 0x27: r[rd] = ~(r[rs] | r[rt]); break;
            case 0x2a: r[rd] = r[rs] < r[rt] ? 1 : 0; break;
            case 0x2b: r[rd] = (r[rs] >>> 0) < (r[rt] >>> 0) ? 1 : 0; break;
          }
          break;
        }
        case 0x01: { // REGIMM
          const s = r[rs];
          const take = (rt & 1) ? s >= 0 : s < 0;
          if ((rt & 0x1e) === 0x10) r[31] = pc + 8;
          if (take) this.branch(pc + 4 + ((op << 16) >> 14));
          break;
        }
        case 0x02: { // J
          const t = ((pc + 4) & 0xf0000000) | ((op & 0x3ffffff) << 2);
          if (t === pc && this.read32(pc + 4) === 0) this.idle = true;
          this.branch(t); break;
        }
        case 0x03: r[31] = pc + 8; this.branch(((pc + 4) & 0xf0000000) | ((op & 0x3ffffff) << 2)); break;
        case 0x04: // BEQ
          if (r[rs] === r[rt]) {
            const t = pc + 4 + ((op << 16) >> 14);
            if (t === pc && this.read32(pc + 4) === 0) this.idle = true;
            this.branch(t);
          }
          break;
        case 0x05: // BNE
          if (r[rs] !== r[rt]) {
            const t = pc + 4 + ((op << 16) >> 14);
            if (t === pc && this.read32(pc + 4) === 0) this.idle = true;
            this.branch(t);
          }
          break;
        case 0x06: if (r[rs] <= 0) this.branch(pc + 4 + ((op << 16) >> 14)); break;
        case 0x07: if (r[rs] > 0) this.branch(pc + 4 + ((op << 16) >> 14)); break;
        case 0x08: case 0x09: r[rt] = (r[rs] + ((op << 16) >> 16)) | 0; break;
        case 0x0a: r[rt] = r[rs] < ((op << 16) >> 16) ? 1 : 0; break;
        case 0x0b: r[rt] = (r[rs] >>> 0) < (((op << 16) >> 16) >>> 0) ? 1 : 0; break;
        case 0x0c: r[rt] = r[rs] & (op & 0xffff); break;
        case 0x0d: r[rt] = r[rs] | (op & 0xffff); break;
        case 0x0e: r[rt] = r[rs] ^ (op & 0xffff); break;
        case 0x0f: r[rt] = op << 16; break;
        case 0x10: { // COP0
          const rd = (op >>> 11) & 31;
          if (rs === 0) r[rt] = rd === 12 ? this.sr : rd === 13 ? this.cause : rd === 14 ? this.epc : rd === 15 ? 2 : 0;
          else if (rs === 4) {
            if (rd === 12) this.sr = r[rt];
            else if (rd === 13) this.cause = (this.cause & ~0x300) | (r[rt] & 0x300);
          } else if (rs === 16 && (op & 63) === 0x10) this.rfe();
          break;
        }
        case 0x12: // COP2 (GTE) is not used by sound drivers
          if (rs === 0 || rs === 2) r[rt] = 0;
          break;
        case 0x20: r[rt] = (this.read8(r[rs] + ((op << 16) >> 16)) << 24) >> 24; break;
        case 0x21: r[rt] = (this.read16(r[rs] + ((op << 16) >> 16)) << 16) >> 16; break;
        case 0x22: { // LWL
          const a = (r[rs] + ((op << 16) >> 16)) | 0, w = this.read32(a & ~3), c = r[rt];
          switch (a & 3) {
            case 0: r[rt] = (c & 0x00ffffff) | (w << 24); break;
            case 1: r[rt] = (c & 0x0000ffff) | (w << 16); break;
            case 2: r[rt] = (c & 0x000000ff) | (w << 8); break;
            default: r[rt] = w;
          }
          break;
        }
        case 0x23: r[rt] = this.read32(r[rs] + ((op << 16) >> 16)); break;
        case 0x24: r[rt] = this.read8(r[rs] + ((op << 16) >> 16)); break;
        case 0x25: r[rt] = this.read16(r[rs] + ((op << 16) >> 16)); break;
        case 0x26: { // LWR
          const a = (r[rs] + ((op << 16) >> 16)) | 0, w = this.read32(a & ~3), c = r[rt];
          switch (a & 3) {
            case 0: r[rt] = w; break;
            case 1: r[rt] = (c & 0xff000000) | (w >>> 8); break;
            case 2: r[rt] = (c & 0xffff0000) | (w >>> 16); break;
            default: r[rt] = (c & 0xffffff00) | (w >>> 24);
          }
          break;
        }
        case 0x28: this.write8(r[rs] + ((op << 16) >> 16), r[rt] & 0xff); break;
        case 0x29: this.write16(r[rs] + ((op << 16) >> 16), r[rt] & 0xffff); break;
        case 0x2a: { // SWL
          const a = (r[rs] + ((op << 16) >> 16)) | 0, al = a & ~3, m = this.read32(al), c = r[rt];
          let v;
          switch (a & 3) {
            case 0: v = (m & 0xffffff00) | (c >>> 24); break;
            case 1: v = (m & 0xffff0000) | (c >>> 16); break;
            case 2: v = (m & 0xff000000) | (c >>> 8); break;
            default: v = c;
          }
          this.write32(al, v);
          break;
        }
        case 0x2b: this.write32(r[rs] + ((op << 16) >> 16), r[rt]); break;
        case 0x2e: { // SWR
          const a = (r[rs] + ((op << 16) >> 16)) | 0, al = a & ~3, m = this.read32(al), c = r[rt];
          let v;
          switch (a & 3) {
            case 0: v = c; break;
            case 1: v = (m & 0x000000ff) | (c << 8); break;
            case 2: v = (m & 0x0000ffff) | (c << 16); break;
            default: v = (m & 0x00ffffff) | (c << 24);
          }
          this.write32(al, v);
          break;
        }
        // LWC2 / SWC2 and others: ignored
      }
    }

    mult(a, b, signed) {
      const ua = a >>> 0, ub = b >>> 0;
      const al = ua & 0xffff, ah = ua >>> 16, bl = ub & 0xffff, bh = ub >>> 16;
      const ll = al * bl, lh = al * bh, hl = ah * bl, hh = ah * bh;
      const mid = (ll >>> 16) + (lh & 0xffff) + (hl & 0xffff);
      this.lo = ((mid << 16) | (ll & 0xffff)) | 0;
      let hi = hh + (lh >>> 16) + (hl >>> 16) + Math.floor(mid / 65536);
      if (signed) { if (a < 0) hi -= ub; if (b < 0) hi -= ua; }
      this.hi = hi | 0;
    }

    // Call guest code from the HLE BIOS and run it until it returns.
    softCall(addr, a0, a1) {
      const r = this.r;
      const sPc = this.pc, sNpc = this.npc, sBr = this.branchNext, sRa = r[31];
      if (a0 !== undefined) r[4] = a0;
      if (a1 !== undefined) r[5] = a1;
      r[31] = MAGIC_RA;
      this.pc = addr | 0; this.npc = (addr + 4) | 0; this.branchNext = false;
      let guard = 0;
      while (this.pc !== MAGIC_RA && guard++ < 2000000) this.step();
      const v0 = r[2];
      r[31] = sRa;
      this.pc = sPc; this.npc = sNpc; this.branchNext = sBr;
      return v0;
    }

    // ---------- HLE BIOS ----------
    hle(entry) {
      if (entry === 0x80) { this.hleException(); return; }
      const r = this.r;
      const fn = r[9] & 0xff;
      let ret = true;
      if (entry === 0xa0) ret = this.hleA(fn);
      else if (entry === 0xb0) ret = this.hleB(fn);
      else ret = this.hleC(fn);
      if (ret !== false) { this.pc = r[31]; this.npc = (this.pc + 4) | 0; this.branchNext = false; }
    }

    note(table, fn) {
      const key = table + fn.toString(16);
      if (!this.k.unknown[key]) this.k.unknown[key] = 0;
      this.k.unknown[key]++;
    }

    hleException() {
      const r = this.r, k = this.k;
      const code = (this.cause >> 2) & 0x1f;
      if (code === 0) {
        k.saved.set(r); k.saved[32] = this.hi; k.saved[33] = this.lo;
        r[29] = KSTACK;
        // root counter / vblank events
        for (let n = 0; n < 4; n++) {
          const bit = n === 3 ? 1 : (0x10 << n);
          if (this.istat & this.imask & bit) {
            this.deliverEvent((0xf2000000 + n) | 0, 0x2);
            if (k.clearRCnt[n] && n !== 3) this.istat &= ~bit;
          }
        }
        // interrupt handler chains
        for (let pri = 0; pri < 4; pri++) {
          for (const s of k.intrp[pri].slice()) {
            const func1 = this.read32(s + 8), func2 = this.read32(s + 4);
            if (func1) {
              const v = this.softCall(func1);
              if (v && func2) this.softCall(func2, v);
            }
          }
        }
        if (k.jmpInt) {
          const b = k.jmpInt;
          r[31] = this.read32(b); r[29] = this.read32(b + 4); r[30] = this.read32(b + 8);
          for (let i = 0; i < 8; i++) r[16 + i] = this.read32(b + 12 + i * 4);
          r[28] = this.read32(b + 44);
          r[2] = 1;
          this.pc = r[31]; this.npc = (this.pc + 4) | 0; this.branchNext = false;
          return;
        }
        this.istat = 0;
        this.returnFromException();
        return;
      }
      if (code === 8) { // syscall
        const a0 = r[4];
        if (a0 === 1) { r[2] = (this.sr & 0x4) ? 1 : 0; this.sr &= ~0x404; }
        else if (a0 === 2) { this.sr |= 0x404; }
      }
      this.pc = (this.epc + 4) | 0; this.npc = (this.pc + 4) | 0; this.branchNext = false;
      this.rfe();
    }

    returnFromException() {
      const r = this.r, k = this.k;
      r.set(k.saved.subarray(0, 32)); this.hi = k.saved[32]; this.lo = k.saved[33];
      this.pc = this.epc; this.npc = (this.pc + 4) | 0; this.branchNext = false;
      this.rfe();
    }

    deliverEvent(cls, spec) {
      for (const e of this.k.events) {
        if (e.status !== EV_ENABLED || e.cls !== cls || e.spec !== spec) continue;
        if (e.mode === EV_MODE_READY) e.status = EV_READY;
        else if (e.mode === EV_MODE_CALL && e.func) this.softCall(e.func);
      }
    }

    event(h) { return this.k.events[h & 0xffff]; }

    // memory helpers for BIOS functions
    cstr(a) { let s = ''; for (let i = 0; i < 4096; i++) { const c = this.read8(a + i); if (!c) break; s += String.fromCharCode(c); } return s; }

    malloc(size) {
      const h = this.k.heap;
      if (!h) return 0;
      size = (size + 7) & ~7;
      for (let i = 0; i < h.blocks.length; i++) {
        const b = h.blocks[i];
        if (!b[2] && b[1] >= size) {
          if (b[1] > size + 8) h.blocks.splice(i + 1, 0, [b[0] + size, b[1] - size, false]);
          b[1] = size; b[2] = true;
          return b[0];
        }
      }
      return 0;
    }
    free(a) {
      const h = this.k.heap;
      if (!h) return;
      const i = h.blocks.findIndex((b) => b[0] === a);
      if (i < 0) return;
      h.blocks[i][2] = false;
      // merge free neighbours
      for (let j = h.blocks.length - 2; j >= 0; j--) {
        const b = h.blocks[j], c = h.blocks[j + 1];
        if (!b[2] && !c[2]) { b[1] += c[1]; h.blocks.splice(j + 1, 1); }
      }
    }

    hleA(fn) {
      const r = this.r;
      const a0 = r[4], a1 = r[5], a2 = r[6];
      switch (fn) {
        case 0x13: { // setjmp
          this.write32(a0, r[31]); this.write32(a0 + 4, r[29]); this.write32(a0 + 8, r[30]);
          for (let i = 0; i < 8; i++) this.write32(a0 + 12 + i * 4, r[16 + i]);
          this.write32(a0 + 44, r[28]);
          r[2] = 0; break;
        }
        case 0x14: { // longjmp
          r[31] = this.read32(a0); r[29] = this.read32(a0 + 4); r[30] = this.read32(a0 + 8);
          for (let i = 0; i < 8; i++) r[16 + i] = this.read32(a0 + 12 + i * 4);
          r[28] = this.read32(a0 + 44);
          r[2] = a1 || 1; break;
        }
        case 0x15: { let d = a0; while (this.read8(d)) d++; let s = a1, c; do { c = this.read8(s++); this.write8(d++, c); } while (c); r[2] = a0; break; } // strcat
        case 0x17: { const x = this.cstr(a0), y = this.cstr(a1); r[2] = x < y ? -1 : x > y ? 1 : 0; break; } // strcmp
        case 0x18: { const x = this.cstr(a0).slice(0, a2), y = this.cstr(a1).slice(0, a2); r[2] = x < y ? -1 : x > y ? 1 : 0; break; }
        case 0x19: { let i = 0, c; do { c = this.read8(a1 + i); this.write8(a0 + i, c); i++; } while (c); r[2] = a0; break; } // strcpy
        case 0x1a: { let i = 0; for (; i < a2; i++) { const c = this.read8(a1 + i); this.write8(a0 + i, c); if (!c) break; } for (; i < a2; i++) this.write8(a0 + i, 0); r[2] = a0; break; }
        case 0x1b: r[2] = this.cstr(a0).length; break; // strlen
        case 0x25: r[2] = (a0 >= 97 && a0 <= 122) ? a0 - 32 : a0; break;
        case 0x26: r[2] = (a0 >= 65 && a0 <= 90) ? a0 + 32 : a0; break;
        case 0x27: for (let i = 0; i < a2; i++) this.write8(a1 + i, this.read8(a0 + i)); break; // bcopy
        case 0x28: for (let i = 0; i < a1; i++) this.write8(a0 + i, 0); break; // bzero
        case 0x29: case 0x2d: { // bcmp / memcmp
          let res = 0;
          for (let i = 0; i < a2; i++) { const d = this.read8(a0 + i) - this.read8(a1 + i); if (d) { res = d; break; } }
          r[2] = res; break;
        }
        case 0x2a: for (let i = 0; i < a2; i++) this.write8(a0 + i, this.read8(a1 + i)); r[2] = a0; break; // memcpy
        case 0x2b: for (let i = 0; i < a2; i++) this.write8(a0 + i, a1); r[2] = a0; break; // memset
        case 0x2c: { // memmove
          if (a0 > a1) for (let i = a2 - 1; i >= 0; i--) this.write8(a0 + i, this.read8(a1 + i));
          else for (let i = 0; i < a2; i++) this.write8(a0 + i, this.read8(a1 + i));
          r[2] = a0; break;
        }
        case 0x2f: this.k.rand = (Math.imul(this.k.rand, 1103515245) + 12345) | 0; r[2] = (this.k.rand >>> 16) & 0x7fff; break;
        case 0x30: this.k.rand = a0; break;
        case 0x33: r[2] = this.malloc(a0); break;
        case 0x34: this.free(a0); break;
        case 0x37: { const n = a0 * a1, p = this.malloc(n); for (let i = 0; i < n; i++) this.write8(p + i, 0); r[2] = p; break; }
        case 0x38: { // realloc
          if (!a0) { r[2] = this.malloc(a1); break; }
          const b = this.k.heap && this.k.heap.blocks.find((x) => x[0] === a0);
          const p = this.malloc(a1);
          if (p && b) for (let i = 0; i < Math.min(b[1], a1); i++) this.write8(p + i, this.read8(a0 + i));
          this.free(a0); r[2] = p; break;
        }
        case 0x39: this.k.heap = { start: a0, end: a0 + a1, blocks: [[a0 | 0, a1 | 0, false]] }; break; // InitHeap
        case 0x3a: case 0x3b: this.pc = this.npc = 0; return false; // exit
        case 0x3f: case 0x44: case 0x49: case 0x72: case 0x96: case 0x97: case 0x9f: case 0xa1: case 0xab: r[2] = 0; break;
        default: this.note('A', fn); r[2] = 0;
      }
      return true;
    }

    rcntIndex(spec) { return spec & 3; }

    hleB(fn) {
      const r = this.r, k = this.k;
      const a0 = r[4], a1 = r[5], a2 = r[6], a3 = r[7];
      switch (fn) {
        case 0x00: { const p = k.kheap; k.kheap = (k.kheap + ((a0 + 7) & ~7)) | 0; r[2] = p; break; } // SysMalloc
        case 0x02: { // SetRCnt
          const n = a0 & 3;
          if (n !== 3) {
            this.syncTimers();
            let mode = 0;
            if (a2 & 0x1000) mode |= 0x50;
            if (a2 & 0x0100) mode |= 0x08;
            if (a2 & 0x0010) mode |= 0x01;
            if (a2 & 0x0001) mode |= n === 2 ? 0x200 : 0x100;
            this.ttarget[n] = a1 & 0xffff;
            this.tmode[n] = mode | 0x400; this.tval[n] = 0; this.tfired[n] = 0; this.tfrac[n] = 0;
          }
          r[2] = 1; break;
        }
        case 0x03: { const n = a0 & 3; this.syncTimers(); r[2] = n === 3 ? 0 : this.tval[n]; break; } // GetRCnt
        case 0x04: { const n = a0 & 3; this.imask |= n === 3 ? 1 : (0x10 << n); r[2] = 1; break; } // StartRCnt
        case 0x05: { const n = a0 & 3; this.imask &= ~(n === 3 ? 1 : (0x10 << n)); r[2] = 1; break; } // StopRCnt
        case 0x06: { const n = a0 & 3; if (n !== 3) { this.tval[n] = 0; } r[2] = 1; break; } // ResetRCnt
        case 0x07: this.deliverEvent(a0, a1); r[2] = 1; break;
        case 0x08: { // OpenEvent
          let i = k.events.findIndex((e) => e.status === EV_FREE);
          if (i < 0) { i = k.events.length; k.events.push({}); }
          k.events[i] = { cls: a0, spec: a1, mode: a2, func: a3, status: EV_DISABLED };
          r[2] = (0xf1000000 | i) | 0; break;
        }
        case 0x09: { const e = this.event(a0); if (e) e.status = EV_FREE; r[2] = 1; break; } // CloseEvent
        case 0x0a: { // WaitEvent (blocks until the event is ready)
          const e = this.event(a0);
          if (!e) { r[2] = 0; break; }
          if (e.status === EV_READY) { e.status = EV_ENABLED; r[2] = 1; break; }
          if (e.status === EV_ENABLED) { this.idle = true; return false; }
          r[2] = 0; break;
        }
        case 0x0b: { const e = this.event(a0); if (e && e.status === EV_READY) { e.status = EV_ENABLED; r[2] = 1; } else r[2] = 0; break; }
        case 0x0c: { const e = this.event(a0); if (e && e.status !== EV_FREE) e.status = EV_ENABLED; r[2] = 1; break; }
        case 0x0d: { const e = this.event(a0); if (e && e.status !== EV_FREE) e.status = EV_DISABLED; r[2] = 1; break; }
        case 0x0e: r[2] = 0xff000001 | 0; break; // OpenThread
        case 0x0f: case 0x10: r[2] = 1; break;
        case 0x12: case 0x13: case 0x14: case 0x15: r[2] = 1; break; // pads
        case 0x16: r[2] = 0; break;
        case 0x17: this.returnFromException(); return false;
        case 0x18: k.jmpInt = 0; break;
        case 0x19: k.jmpInt = a0; break;
        case 0x20: { // UnDeliverEvent
          for (const e of k.events) if (e.cls === a0 && e.spec === a1 && e.status === EV_READY && e.mode === EV_MODE_READY) e.status = EV_ENABLED;
          break;
        }
        case 0x3d: case 0x3f: case 0x47: case 0x4a: case 0x4b: case 0x4d: case 0x4e: case 0x4f: case 0x50: case 0x5b: r[2] = 1; break;
        case 0x56: r[2] = 0x674; break; // GetC0Table
        case 0x57: r[2] = 0x874; break; // GetB0Table
        default: this.note('B', fn); r[2] = 0;
      }
      return true;
    }

    hleC(fn) {
      const r = this.r, k = this.k;
      const a0 = r[4], a1 = r[5];
      switch (fn) {
        case 0x02: { const q = k.intrp[a0 & 3]; if (!q.includes(a1)) q.push(a1); r[2] = 0; break; } // SysEnqIntRP
        case 0x03: { const q = k.intrp[a0 & 3], i = q.indexOf(a1); if (i >= 0) q.splice(i, 1); r[2] = 0; break; } // SysDeqIntRP
        case 0x0a: { const n = a0 & 3, old = k.clearRCnt[n]; k.clearRCnt[n] = a1 ? 1 : 0; r[2] = old; break; } // ChangeClearRCnt
        case 0x00: case 0x01: case 0x07: case 0x08: case 0x0c: case 0x12: case 0x1c: r[2] = 0; break;
        default: this.note('C', fn); r[2] = 0;
      }
      return true;
    }

    // Run the system for one output sample and produce it.
    sample(out) {
      const end = this.cycles + CYCLES_PER_SAMPLE;
      this.run(end);
      this.syncTimers();
      this.spu.sample(out);
      if (this.spu.irqFlag) { this.spu.irqFlag = false; this.istat |= 0x200; }
    }
  }

  const api = { PSX, SAMPLE_RATE, CPU_HZ };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.PSFPSX = api;
})(typeof window !== 'undefined' ? window : globalThis);
