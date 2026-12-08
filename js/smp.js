// SPC700 (S-SMP) CPU emulator
// Runs at 1.024 MHz. Instruction-level emulation with cycle counting.
(function (global) {
  'use strict';

  const IPL_ROM = new Uint8Array([
    0xCD, 0xEF, 0xBD, 0xE8, 0x00, 0xC6, 0x1D, 0xD0, 0xFC, 0x8F, 0xAA, 0xF4, 0x8F, 0xBB, 0xF5, 0x78,
    0xCC, 0xF4, 0xD0, 0xFB, 0x2F, 0x19, 0xEB, 0xF4, 0xD0, 0xFC, 0x7E, 0xF4, 0xD0, 0x0B, 0xE4, 0xF5,
    0xCB, 0xF4, 0xD7, 0x00, 0xFC, 0xD0, 0xF3, 0xAB, 0x01, 0x10, 0xEF, 0x7E, 0xF4, 0x10, 0xEB, 0xBA,
    0xF6, 0xDA, 0x00, 0xBA, 0xF4, 0xC4, 0xF4, 0xDD, 0x5D, 0xD0, 0xDB, 0x1F, 0x00, 0x00, 0xC0, 0xFF,
  ]);

  // Base cycle counts (branches add 2 when taken, except BRA which is already included)
  const CYCLES = new Uint8Array([
    2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 5, 4, 5, 4, 6, 8,
    2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 6, 5, 2, 2, 4, 6,
    2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 5, 4, 5, 4, 5, 4,
    2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 6, 5, 2, 2, 3, 8,
    2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 4, 4, 5, 4, 6, 6,
    2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 4, 5, 2, 2, 4, 3,
    2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 4, 4, 5, 4, 5, 5,
    2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 3, 6,
    2, 8, 4, 5, 3, 4, 3, 6, 2, 6, 5, 4, 5, 2, 4, 5,
    2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 12, 5,
    3, 8, 4, 5, 3, 4, 3, 6, 2, 6, 4, 4, 5, 2, 4, 4,
    2, 8, 4, 5, 4, 5, 5, 6, 5, 5, 5, 5, 2, 2, 3, 4,
    3, 8, 4, 5, 4, 5, 4, 7, 2, 5, 6, 4, 5, 2, 4, 9,
    2, 8, 4, 5, 5, 6, 6, 7, 4, 5, 5, 5, 2, 2, 6, 3,
    2, 8, 4, 5, 3, 4, 3, 6, 2, 4, 5, 3, 4, 3, 4, 3,
    2, 8, 4, 5, 4, 5, 5, 6, 3, 4, 5, 4, 2, 2, 4, 3,
  ]);

  class Timer {
    constructor(period) {
      this.period = period; // CPU cycles per stage tick (128 for 8kHz, 16 for 64kHz)
      this.enabled = false;
      this.target = 0;
      this.stage = 0;
      this.out = 0;
      this.div = 0;
    }
    tick(cycles) {
      this.div += cycles;
      if (!this.enabled) {
        this.div %= this.period;
        return;
      }
      while (this.div >= this.period) {
        this.div -= this.period;
        this.stage = (this.stage + 1) & 0xFF;
        if (this.stage === this.target) {
          this.stage = 0;
          this.out = (this.out + 1) & 0x0F;
        }
      }
    }
  }

  class SMP {
    constructor() {
      this.ram = new Uint8Array(0x10000);
      this.dsp = null;
      this.timers = [new Timer(128), new Timer(128), new Timer(16)];
      this.portsIn = new Uint8Array(4);
      this.portsOut = new Uint8Array(4);
      this.dspAddr = 0;
      this.romEnabled = true;
      this.reset();
    }

    reset() {
      this.a = 0; this.x = 0; this.y = 0; this.sp = 0xEF; this.pc = 0xFFC0;
      this.fN = 0; this.fV = 0; this.fP = 0; this.fB = 0; this.fH = 0; this.fI = 0; this.fZ = 0; this.fC = 0;
      this.halted = false;
      this.cycleDebt = 0;
    }

    // ---------- state save / restore (RAM is handled by the caller) ----------
    getState() {
      return {
        a: this.a, x: this.x, y: this.y, sp: this.sp, pc: this.pc, psw: this.getPSW(),
        halted: this.halted, cycleDebt: this.cycleDebt,
        timers: this.timers.map((t) => ({ enabled: t.enabled, target: t.target, stage: t.stage, out: t.out, div: t.div })),
        portsIn: this.portsIn.slice(), portsOut: this.portsOut.slice(),
        dspAddr: this.dspAddr, romEnabled: this.romEnabled,
      };
    }
    setState(s) {
      this.a = s.a; this.x = s.x; this.y = s.y; this.sp = s.sp; this.pc = s.pc; this.setPSW(s.psw);
      this.halted = s.halted; this.cycleDebt = s.cycleDebt;
      s.timers.forEach((ts, i) => Object.assign(this.timers[i], ts));
      this.portsIn.set(s.portsIn); this.portsOut.set(s.portsOut);
      this.dspAddr = s.dspAddr; this.romEnabled = s.romEnabled;
    }

    // ---------- flags ----------
    getPSW() {
      return (this.fN ? 0x80 : 0) | (this.fV ? 0x40 : 0) | (this.fP ? 0x20 : 0) | (this.fB ? 0x10 : 0) |
        (this.fH ? 0x08 : 0) | (this.fI ? 0x04 : 0) | (this.fZ ? 0x02 : 0) | (this.fC ? 0x01 : 0);
    }
    setPSW(v) {
      this.fN = (v >> 7) & 1; this.fV = (v >> 6) & 1; this.fP = (v >> 5) & 1; this.fB = (v >> 4) & 1;
      this.fH = (v >> 3) & 1; this.fI = (v >> 2) & 1; this.fZ = (v >> 1) & 1; this.fC = v & 1;
    }
    nz(v) {
      this.fN = (v >> 7) & 1;
      this.fZ = (v & 0xFF) === 0 ? 1 : 0;
    }

    // ---------- I/O ----------
    loadIO(f1, dspAddr, ports, targets, counters) {
      for (let i = 0; i < 3; i++) {
        const t = this.timers[i];
        t.enabled = !!((f1 >> i) & 1);
        t.target = targets[i];
        t.stage = 0;
        t.out = counters[i] & 0x0F;
        t.div = 0;
      }
      this.romEnabled = !!(f1 & 0x80);
      this.dspAddr = dspAddr;
      for (let i = 0; i < 4; i++) this.portsIn[i] = ports[i];
    }

    readIO(addr) {
      switch (addr) {
        case 0xF2: return this.dspAddr;
        case 0xF3: return this.dsp.read(this.dspAddr & 0x7F);
        case 0xF4: case 0xF5: case 0xF6: case 0xF7: return this.portsIn[addr - 0xF4];
        case 0xF8: case 0xF9: return this.ram[addr];
        case 0xFD: case 0xFE: case 0xFF: {
          const t = this.timers[addr - 0xFD];
          const v = t.out;
          t.out = 0;
          return v;
        }
        default: return 0;
      }
    }

    writeIO(addr, v) {
      switch (addr) {
        case 0xF1: {
          for (let i = 0; i < 3; i++) {
            const t = this.timers[i];
            const en = !!((v >> i) & 1);
            if (en && !t.enabled) { t.stage = 0; t.out = 0; }
            t.enabled = en;
          }
          if (v & 0x10) { this.portsIn[0] = 0; this.portsIn[1] = 0; }
          if (v & 0x20) { this.portsIn[2] = 0; this.portsIn[3] = 0; }
          this.romEnabled = !!(v & 0x80);
          break;
        }
        case 0xF2: this.dspAddr = v; break;
        case 0xF3: if (this.dspAddr < 0x80) this.dsp.write(this.dspAddr, v); break;
        case 0xF4: case 0xF5: case 0xF6: case 0xF7: this.portsOut[addr - 0xF4] = v; break;
        case 0xFA: case 0xFB: case 0xFC: this.timers[addr - 0xFA].target = v; break;
        default: break;
      }
    }

    // ---------- memory ----------
    rd(addr) {
      if (addr >= 0xF0 && addr <= 0xFF) return this.readIO(addr);
      if (addr >= 0xFFC0 && this.romEnabled) return IPL_ROM[addr - 0xFFC0];
      return this.ram[addr];
    }
    wr(addr, v) {
      if (addr >= 0xF0 && addr <= 0xFF) this.writeIO(addr, v);
      this.ram[addr] = v;
    }
    fetch() {
      const v = this.rd(this.pc);
      this.pc = (this.pc + 1) & 0xFFFF;
      return v;
    }
    fetch16() {
      const lo = this.fetch();
      return lo | (this.fetch() << 8);
    }
    dp(a) { return (this.fP ? 0x100 : 0) | (a & 0xFF); }
    rdw(a) { return this.rd(this.dp(a)) | (this.rd(this.dp(a + 1)) << 8); }
    push(v) { this.wr(0x100 | this.sp, v); this.sp = (this.sp - 1) & 0xFF; }
    pop() { this.sp = (this.sp + 1) & 0xFF; return this.rd(0x100 | this.sp); }

    // addressing helpers (return effective addresses)
    aDp() { return this.dp(this.fetch()); }
    aDpX() { return this.dp(this.fetch() + this.x); }
    aDpY() { return this.dp(this.fetch() + this.y); }
    aAbs() { return this.fetch16(); }
    aAbsX() { return (this.fetch16() + this.x) & 0xFFFF; }
    aAbsY() { return (this.fetch16() + this.y) & 0xFFFF; }
    aIndX() { const t = this.fetch() + this.x; return this.rd(this.dp(t)) | (this.rd(this.dp(t + 1)) << 8); }
    aIndY() { const t = this.fetch(); return ((this.rd(this.dp(t)) | (this.rd(this.dp(t + 1)) << 8)) + this.y) & 0xFFFF; }

    // ---------- ALU ----------
    alu(op, a, b) {
      let r;
      switch (op) {
        case 0: r = a | b; this.nz(r); return r;
        case 1: r = a & b; this.nz(r); return r;
        case 2: r = a ^ b; this.nz(r); return r;
        case 3: r = a - b; this.fC = r >= 0 ? 1 : 0; this.nz(r & 0xFF); return a;
        case 4: return this.adc(a, b);
        default: return this.adc(a, b ^ 0xFF);
      }
    }
    adc(a, b) {
      const r = a + b + this.fC;
      this.fV = (~(a ^ b) & (a ^ r) & 0x80) ? 1 : 0;
      this.fH = ((a ^ b ^ r) & 0x10) ? 1 : 0;
      this.fC = r > 0xFF ? 1 : 0;
      this.nz(r & 0xFF);
      return r & 0xFF;
    }
    cmp(a, b) {
      const r = a - b;
      this.fC = r >= 0 ? 1 : 0;
      this.nz(r & 0xFF);
    }
    rmw(op, v) {
      let r;
      switch (op) {
        case 0: this.fC = (v >> 7) & 1; r = (v << 1) & 0xFF; break;                 // ASL
        case 1: r = ((v << 1) | this.fC) & 0xFF; this.fC = (v >> 7) & 1; break;     // ROL
        case 2: this.fC = v & 1; r = v >> 1; break;                                  // LSR
        case 3: r = (v >> 1) | (this.fC << 7); this.fC = v & 1; break;              // ROR
        case 4: r = (v - 1) & 0xFF; break;                                           // DEC
        default: r = (v + 1) & 0xFF; break;                                          // INC
      }
      this.nz(r);
      return r;
    }
    branch(cond) {
      const rel = this.fetch();
      if (cond) {
        this.pc = (this.pc + ((rel << 24) >> 24)) & 0xFFFF;
        return 2;
      }
      return 0;
    }
    memBit() {
      const t = this.fetch16();
      return [t & 0x1FFF, t >> 13];
    }

    // Run for at least `cycles` CPU cycles (carrying over the excess).
    run(cycles) {
      this.cycleDebt += cycles;
      const timers = this.timers;
      while (this.cycleDebt > 0) {
        const c = this.halted ? cycles : this.step();
        this.cycleDebt -= c;
        timers[0].tick(c); timers[1].tick(c); timers[2].tick(c);
        if (this.halted) break;
      }
    }

    // Executes one instruction. Returns cycles used.
    step() {
      const op = this.fetch();
      let cyc = CYCLES[op];
      const lo = op & 0x0F;
      const row = op >> 4;

      // ---- generic groups ----
      if (lo === 0x01) { // TCALL n
        const vec = 0xFFDE - (row << 1);
        this.push(this.pc >> 8); this.push(this.pc & 0xFF);
        this.pc = this.rd(vec) | (this.rd(vec + 1) << 8);
        return cyc;
      }
      if (lo === 0x02) { // SET1 / CLR1 dp.bit
        const a = this.aDp();
        const m = 1 << (op >> 5);
        const v = this.rd(a);
        this.wr(a, (row & 1) ? (v & ~m) : (v | m));
        return cyc;
      }
      if (lo === 0x03) { // BBS / BBC dp.bit, rel
        const a = this.aDp();
        const v = (this.rd(a) >> (op >> 5)) & 1;
        return cyc + this.branch((row & 1) ? v === 0 : v === 1);
      }
      if (row < 0x0C && lo >= 0x04 && lo <= 0x09) { // ALU group
        const kind = op >> 5;
        if (!(row & 1)) {
          switch (lo) {
            case 4: this.a = this.alu(kind, this.a, this.rd(this.aDp())); break;
            case 5: this.a = this.alu(kind, this.a, this.rd(this.aAbs())); break;
            case 6: this.a = this.alu(kind, this.a, this.rd(this.dp(this.x))); break;
            case 7: this.a = this.alu(kind, this.a, this.rd(this.aIndX())); break;
            case 8: this.a = this.alu(kind, this.a, this.fetch()); break;
            case 9: {
              const s = this.rd(this.aDp());
              const da = this.aDp();
              const r = this.alu(kind, this.rd(da), s);
              if (kind !== 3) this.wr(da, r);
              break;
            }
          }
        } else {
          switch (lo) {
            case 4: this.a = this.alu(kind, this.a, this.rd(this.aDpX())); break;
            case 5: this.a = this.alu(kind, this.a, this.rd(this.aAbsX())); break;
            case 6: this.a = this.alu(kind, this.a, this.rd(this.aAbsY())); break;
            case 7: this.a = this.alu(kind, this.a, this.rd(this.aIndY())); break;
            case 8: {
              const imm = this.fetch();
              const da = this.aDp();
              const r = this.alu(kind, this.rd(da), imm);
              if (kind !== 3) this.wr(da, r);
              break;
            }
            case 9: {
              const s = this.rd(this.dp(this.y));
              const da = this.dp(this.x);
              const r = this.alu(kind, this.rd(da), s);
              if (kind !== 3) this.wr(da, r);
              break;
            }
          }
        }
        return cyc;
      }
      if (row < 0x0C && (lo === 0x0B || lo === 0x0C)) { // shift / inc / dec group
        const kind = op >> 5;
        if (lo === 0x0C && (row & 1)) {
          this.a = this.rmw(kind, this.a);
        } else {
          const a = lo === 0x0C ? this.aAbs() : ((row & 1) ? this.aDpX() : this.aDp());
          this.wr(a, this.rmw(kind, this.rd(a)));
        }
        return cyc;
      }

      // ---- individual opcodes ----
      let a, v, t, r;
      switch (op) {
        // x0: branches & flags
        case 0x00: break; // NOP
        case 0x10: cyc += this.branch(!this.fN); break;
        case 0x20: this.fP = 0; break;
        case 0x30: cyc += this.branch(this.fN); break;
        case 0x40: this.fP = 1; break;
        case 0x50: cyc += this.branch(!this.fV); break;
        case 0x60: this.fC = 0; break;
        case 0x70: cyc += this.branch(this.fV); break;
        case 0x80: this.fC = 1; break;
        case 0x90: cyc += this.branch(!this.fC); break;
        case 0xA0: this.fI = 1; break;
        case 0xB0: cyc += this.branch(this.fC); break;
        case 0xC0: this.fI = 0; break;
        case 0xD0: cyc += this.branch(!this.fZ); break;
        case 0xE0: this.fV = 0; this.fH = 0; break;
        case 0xF0: cyc += this.branch(this.fZ); break;

        // MOV group (rows C-F, x4-x9)
        case 0xC4: this.wr(this.aDp(), this.a); break;
        case 0xC5: this.wr(this.aAbs(), this.a); break;
        case 0xC6: this.wr(this.dp(this.x), this.a); break;
        case 0xC7: this.wr(this.aIndX(), this.a); break;
        case 0xC8: this.cmp(this.x, this.fetch()); break;
        case 0xC9: this.wr(this.aAbs(), this.x); break;
        case 0xD4: this.wr(this.aDpX(), this.a); break;
        case 0xD5: this.wr(this.aAbsX(), this.a); break;
        case 0xD6: this.wr(this.aAbsY(), this.a); break;
        case 0xD7: this.wr(this.aIndY(), this.a); break;
        case 0xD8: this.wr(this.aDp(), this.x); break;
        case 0xD9: this.wr(this.aDpY(), this.x); break;
        case 0xE4: this.a = this.rd(this.aDp()); this.nz(this.a); break;
        case 0xE5: this.a = this.rd(this.aAbs()); this.nz(this.a); break;
        case 0xE6: this.a = this.rd(this.dp(this.x)); this.nz(this.a); break;
        case 0xE7: this.a = this.rd(this.aIndX()); this.nz(this.a); break;
        case 0xE8: this.a = this.fetch(); this.nz(this.a); break;
        case 0xE9: this.x = this.rd(this.aAbs()); this.nz(this.x); break;
        case 0xF4: this.a = this.rd(this.aDpX()); this.nz(this.a); break;
        case 0xF5: this.a = this.rd(this.aAbsX()); this.nz(this.a); break;
        case 0xF6: this.a = this.rd(this.aAbsY()); this.nz(this.a); break;
        case 0xF7: this.a = this.rd(this.aIndY()); this.nz(this.a); break;
        case 0xF8: this.x = this.rd(this.aDp()); this.nz(this.x); break;
        case 0xF9: this.x = this.rd(this.aDpY()); this.nz(this.x); break;

        // xA
        case 0x0A: [a, t] = this.memBit(); this.fC |= (this.rd(a) >> t) & 1; break;
        case 0x2A: [a, t] = this.memBit(); this.fC |= ((this.rd(a) >> t) & 1) ^ 1; break;
        case 0x4A: [a, t] = this.memBit(); this.fC &= (this.rd(a) >> t) & 1; break;
        case 0x6A: [a, t] = this.memBit(); this.fC &= ((this.rd(a) >> t) & 1) ^ 1; break;
        case 0x8A: [a, t] = this.memBit(); this.fC ^= (this.rd(a) >> t) & 1; break;
        case 0xAA: [a, t] = this.memBit(); this.fC = (this.rd(a) >> t) & 1; break;
        case 0xCA: [a, t] = this.memBit(); v = this.rd(a);
          this.wr(a, this.fC ? (v | (1 << t)) : (v & ~(1 << t))); break;
        case 0xEA: [a, t] = this.memBit(); this.wr(a, this.rd(a) ^ (1 << t)); break;
        case 0x1A: case 0x3A: { // DECW / INCW dp
          t = this.fetch();
          v = this.rdw(t);
          v = (v + (op === 0x1A ? -1 : 1)) & 0xFFFF;
          this.wr(this.dp(t), v & 0xFF); this.wr(this.dp(t + 1), v >> 8);
          this.fN = (v >> 15) & 1; this.fZ = v === 0 ? 1 : 0;
          break;
        }
        case 0x5A: { // CMPW YA,dp
          v = this.rdw(this.fetch());
          r = ((this.y << 8) | this.a) - v;
          this.fC = r >= 0 ? 1 : 0;
          r &= 0xFFFF;
          this.fN = (r >> 15) & 1; this.fZ = r === 0 ? 1 : 0;
          break;
        }
        case 0x7A: case 0x9A: { // ADDW / SUBW YA,dp
          v = this.rdw(this.fetch());
          const ya = (this.y << 8) | this.a;
          if (op === 0x7A) {
            r = ya + v;
            this.fV = (~(ya ^ v) & (ya ^ r) & 0x8000) ? 1 : 0;
            this.fH = ((ya ^ v ^ r) & 0x1000) ? 1 : 0;
            this.fC = r > 0xFFFF ? 1 : 0;
          } else {
            r = ya - v;
            this.fV = ((ya ^ v) & (ya ^ r) & 0x8000) ? 1 : 0;
            this.fH = ((ya ^ v ^ r) & 0x1000) ? 0 : 1;
            this.fC = r >= 0 ? 1 : 0;
          }
          r &= 0xFFFF;
          this.a = r & 0xFF; this.y = r >> 8;
          this.fN = (r >> 15) & 1; this.fZ = r === 0 ? 1 : 0;
          break;
        }
        case 0xBA: // MOVW YA,dp
          t = this.fetch();
          this.a = this.rd(this.dp(t)); this.y = this.rd(this.dp(t + 1));
          this.fN = (this.y >> 7) & 1; this.fZ = (this.a | this.y) === 0 ? 1 : 0;
          break;
        case 0xDA: // MOVW dp,YA
          t = this.fetch();
          this.wr(this.dp(t), this.a); this.wr(this.dp(t + 1), this.y);
          break;
        case 0xFA: // MOV dp,dp
          v = this.rd(this.aDp());
          this.wr(this.aDp(), v);
          break;

        // xB / xC (rows C-F)
        case 0xCB: this.wr(this.aDp(), this.y); break;
        case 0xCC: this.wr(this.aAbs(), this.y); break;
        case 0xDB: this.wr(this.aDpX(), this.y); break;
        case 0xDC: this.y = (this.y - 1) & 0xFF; this.nz(this.y); break;
        case 0xEB: this.y = this.rd(this.aDp()); this.nz(this.y); break;
        case 0xEC: this.y = this.rd(this.aAbs()); this.nz(this.y); break;
        case 0xFB: this.y = this.rd(this.aDpX()); this.nz(this.y); break;
        case 0xFC: this.y = (this.y + 1) & 0xFF; this.nz(this.y); break;

        // xD
        case 0x0D: this.push(this.getPSW()); break;
        case 0x1D: this.x = (this.x - 1) & 0xFF; this.nz(this.x); break;
        case 0x2D: this.push(this.a); break;
        case 0x3D: this.x = (this.x + 1) & 0xFF; this.nz(this.x); break;
        case 0x4D: this.push(this.x); break;
        case 0x5D: this.x = this.a; this.nz(this.x); break;
        case 0x6D: this.push(this.y); break;
        case 0x7D: this.a = this.x; this.nz(this.a); break;
        case 0x8D: this.y = this.fetch(); this.nz(this.y); break;
        case 0x9D: this.x = this.sp; this.nz(this.x); break;
        case 0xAD: this.cmp(this.y, this.fetch()); break;
        case 0xBD: this.sp = this.x; break;
        case 0xCD: this.x = this.fetch(); this.nz(this.x); break;
        case 0xDD: this.a = this.y; this.nz(this.a); break;
        case 0xED: this.fC ^= 1; break;
        case 0xFD: this.y = this.a; this.nz(this.y); break;

        // xE
        case 0x0E: case 0x4E: { // TSET1 / TCLR1 abs
          a = this.aAbs();
          v = this.rd(a);
          this.nz((this.a - v) & 0xFF);
          this.wr(a, op === 0x0E ? (v | this.a) : (v & ~this.a & 0xFF));
          break;
        }
        case 0x1E: this.cmp(this.x, this.rd(this.aAbs())); break;
        case 0x2E: v = this.rd(this.aDp()); cyc += this.branch(this.a !== v); break;
        case 0x3E: this.cmp(this.x, this.rd(this.aDp())); break;
        case 0x5E: this.cmp(this.y, this.rd(this.aAbs())); break;
        case 0x6E: a = this.aDp(); v = (this.rd(a) - 1) & 0xFF; this.wr(a, v); cyc += this.branch(v !== 0); break;
        case 0x7E: this.cmp(this.y, this.rd(this.aDp())); break;
        case 0x8E: this.setPSW(this.pop()); break;
        case 0x9E: { // DIV YA,X
          const ya = (this.y << 8) | this.a;
          const x = this.x;
          this.fV = this.y >= x ? 1 : 0;
          this.fH = (this.y & 15) >= (x & 15) ? 1 : 0;
          let q, rem;
          if (this.y < x * 2) {
            q = Math.floor(ya / x);
            rem = ya - q * x;
          } else {
            q = 255 - Math.floor((ya - x * 0x200) / (256 - x));
            rem = x + ((ya - x * 0x200) % (256 - x));
          }
          this.a = q & 0xFF; this.y = rem & 0xFF;
          this.nz(this.a);
          break;
        }
        case 0xAE: this.a = this.pop(); break;
        case 0xBE: { // DAS
          if (!this.fC || this.a > 0x99) { this.a = (this.a - 0x60) & 0xFF; this.fC = 0; }
          if (!this.fH || (this.a & 0x0F) > 9) this.a = (this.a - 6) & 0xFF;
          this.nz(this.a);
          break;
        }
        case 0xCE: this.x = this.pop(); break;
        case 0xDE: v = this.rd(this.aDpX()); cyc += this.branch(this.a !== v); break;
        case 0xEE: this.y = this.pop(); break;
        case 0xFE: this.y = (this.y - 1) & 0xFF; cyc += this.branch(this.y !== 0); break;

        // xF
        case 0x0F: // BRK
          this.push(this.pc >> 8); this.push(this.pc & 0xFF); this.push(this.getPSW());
          this.fB = 1; this.fI = 0;
          this.pc = this.rd(0xFFDE) | (this.rd(0xFFDF) << 8);
          break;
        case 0x1F: // JMP [abs+X]
          t = this.aAbsX();
          this.pc = this.rd(t) | (this.rd((t + 1) & 0xFFFF) << 8);
          break;
        case 0x2F: this.branch(true); break; // BRA (cycles already included)
        case 0x3F: // CALL abs
          t = this.aAbs();
          this.push(this.pc >> 8); this.push(this.pc & 0xFF);
          this.pc = t;
          break;
        case 0x4F: // PCALL
          t = this.fetch();
          this.push(this.pc >> 8); this.push(this.pc & 0xFF);
          this.pc = 0xFF00 | t;
          break;
        case 0x5F: this.pc = this.aAbs(); break;
        case 0x6F: t = this.pop(); this.pc = t | (this.pop() << 8); break;
        case 0x7F: this.setPSW(this.pop()); t = this.pop(); this.pc = t | (this.pop() << 8); break;
        case 0x8F: v = this.fetch(); this.wr(this.aDp(), v); break;
        case 0x9F: this.a = ((this.a >> 4) | (this.a << 4)) & 0xFF; this.nz(this.a); break;
        case 0xAF: this.wr(this.dp(this.x), this.a); this.x = (this.x + 1) & 0xFF; break;
        case 0xBF: this.a = this.rd(this.dp(this.x)); this.x = (this.x + 1) & 0xFF; this.nz(this.a); break;
        case 0xCF: r = this.y * this.a; this.a = r & 0xFF; this.y = (r >> 8) & 0xFF; this.nz(this.y); break;
        case 0xDF: { // DAA
          if (this.fC || this.a > 0x99) { this.a += 0x60; this.fC = 1; }
          if (this.fH || (this.a & 0x0F) > 9) this.a += 6;
          this.a &= 0xFF;
          this.nz(this.a);
          break;
        }
        case 0xEF: case 0xFF: // SLEEP / STOP
          this.halted = true;
          this.pc = (this.pc - 1) & 0xFFFF;
          break;
        default:
          break;
      }
      return cyc;
    }
  }

  const api = { SMP, IPL_ROM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SPCSMP = api;
})(typeof window !== 'undefined' ? window : globalThis);
