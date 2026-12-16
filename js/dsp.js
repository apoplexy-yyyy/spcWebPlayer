// S-DSP emulator (sample-level). Generates 32 kHz stereo output.
// Supports per-voice muting without affecting emulation state.
(function (global) {
  'use strict';

  const GAUSS = new Int32Array([
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2,
    2, 2, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 5, 5, 5, 5,
    6, 6, 6, 6, 7, 7, 7, 8, 8, 8, 9, 9, 9, 10, 10, 10,
    11, 11, 11, 12, 12, 13, 13, 14, 14, 15, 15, 15, 16, 16, 17, 17,
    18, 19, 19, 20, 20, 21, 21, 22, 23, 23, 24, 24, 25, 26, 27, 27,
    28, 29, 29, 30, 31, 32, 32, 33, 34, 35, 36, 36, 37, 38, 39, 40,
    41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56,
    58, 59, 60, 61, 62, 64, 65, 66, 67, 69, 70, 71, 73, 74, 76, 77,
    78, 80, 81, 83, 84, 86, 87, 89, 90, 92, 94, 95, 97, 99, 100, 102,
    104, 106, 107, 109, 111, 113, 115, 117, 118, 120, 122, 124, 126, 128, 130, 132,
    134, 137, 139, 141, 143, 145, 147, 150, 152, 154, 156, 159, 161, 163, 166, 168,
    171, 173, 175, 178, 180, 183, 186, 188, 191, 193, 196, 199, 201, 204, 207, 210,
    212, 215, 218, 221, 224, 227, 230, 233, 236, 239, 242, 245, 248, 251, 254, 257,
    260, 263, 267, 270, 273, 276, 280, 283, 286, 290, 293, 297, 300, 304, 307, 311,
    314, 318, 321, 325, 328, 332, 336, 339, 343, 347, 351, 354, 358, 362, 366, 370,
    374, 378, 381, 385, 389, 393, 397, 401, 405, 410, 414, 418, 422, 426, 430, 434,
    439, 443, 447, 451, 456, 460, 464, 469, 473, 477, 482, 486, 491, 495, 499, 504,
    508, 513, 517, 522, 527, 531, 536, 540, 545, 550, 554, 559, 563, 568, 573, 577,
    582, 587, 592, 596, 601, 606, 611, 615, 620, 625, 630, 635, 640, 644, 649, 654,
    659, 664, 669, 674, 678, 683, 688, 693, 698, 703, 708, 713, 718, 723, 728, 732,
    737, 742, 747, 752, 757, 762, 767, 772, 777, 782, 787, 792, 797, 802, 806, 811,
    816, 821, 826, 831, 836, 841, 846, 851, 855, 860, 865, 870, 875, 880, 884, 889,
    894, 899, 904, 908, 913, 918, 923, 927, 932, 937, 941, 946, 951, 955, 960, 965,
    969, 974, 978, 983, 988, 992, 997, 1001, 1005, 1010, 1014, 1019, 1023, 1027, 1032, 1036,
    1040, 1045, 1049, 1053, 1057, 1061, 1066, 1070, 1074, 1078, 1082, 1086, 1090, 1094, 1098, 1102,
    1106, 1109, 1113, 1117, 1121, 1125, 1128, 1132, 1136, 1139, 1143, 1146, 1150, 1153, 1157, 1160,
    1164, 1167, 1170, 1174, 1177, 1180, 1183, 1186, 1190, 1193, 1196, 1199, 1202, 1205, 1207, 1210,
    1213, 1216, 1219, 1221, 1224, 1227, 1229, 1232, 1234, 1237, 1239, 1241, 1244, 1246, 1248, 1251,
    1253, 1255, 1257, 1259, 1261, 1263, 1265, 1267, 1269, 1270, 1272, 1274, 1275, 1277, 1279, 1280,
    1282, 1283, 1284, 1286, 1287, 1288, 1290, 1291, 1292, 1293, 1294, 1295, 1296, 1297, 1297, 1298,
    1299, 1300, 1300, 1301, 1302, 1302, 1303, 1303, 1303, 1304, 1304, 1304, 1304, 1304, 1305, 1305,
  ]);

  const COUNTER_RANGE = 2048 * 5 * 3;
  const COUNTER_RATES = [
    COUNTER_RANGE + 1, 2048, 1536, 1280, 1024, 768, 640, 512, 384, 320, 256, 192, 160, 128, 96, 80,
    64, 48, 40, 32, 24, 20, 16, 12, 10, 8, 6, 5, 4, 3, 2, 1,
  ];
  const COUNTER_OFFSETS = [
    1, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536,
    0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 536, 0, 1040, 0, 0,
  ];

  const VIZ_SIZE = 65536; // ~2 s of per-voice history (power of two)

  const ENV_RELEASE = 0, ENV_ATTACK = 1, ENV_DECAY = 2, ENV_SUSTAIN = 3;

  // Global register addresses
  const R_MVOLL = 0x0C, R_MVOLR = 0x1C, R_EVOLL = 0x2C, R_EVOLR = 0x3C, R_KON = 0x4C, R_KOFF = 0x5C,
    R_FLG = 0x6C, R_ENDX = 0x7C, R_EFB = 0x0D, R_PMON = 0x2D, R_NON = 0x3D, R_EON = 0x4D,
    R_DIR = 0x5D, R_ESA = 0x6D, R_EDL = 0x7D;

  const clamp16 = (v) => (v > 32767 ? 32767 : v < -32768 ? -32768 : v);
  const s8 = (v) => (v << 24) >> 24;
  const s16 = (v) => (v << 16) >> 16;

  class Voice {
    constructor(index) {
      this.index = index;
      this.bit = 1 << index;
      this.hist = new Int32Array(4); // [oldest .. newest]
      this.block = new Int32Array(16);
      this.blockPos = 16;
      this.header = 0;
      this.brrAddr = 0;
      this.p1 = 0; this.p2 = 0;
      this.interp = 0;
      this.env = 0;
      this.hiddenEnv = 0;
      this.envMode = ENV_RELEASE;
      this.konDelay = 0;
      this.level = 0; // peak output level (for UI)
      this.swap = null; // sample borrowed from another song while this note plays (see DSP.swap)
      this.swapSrc = -1;
    }
  }

  class DSP {
    constructor(ram) {
      this.ram = ram;
      this.regs = new Uint8Array(128);
      this.voices = [];
      for (let i = 0; i < 8; i++) this.voices.push(new Voice(i));
      this.muteMask = 0;
      this.gain = new Float32Array(8).fill(1); // per-voice output gain (applied after voice volume)
      this.echoHistL = new Int32Array(8);
      this.echoHistR = new Int32Array(8);
      // Per-voice output history (pre-volume, pre-mute) for visualization
      this.viz = [];
      for (let i = 0; i < 8; i++) this.viz.push(new Int16Array(VIZ_SIZE));
      this.vizPos = 0;
      this.instGain = null; // optional Map srcn -> gain (instrument ON/OFF); overrides the channel gain
      this.onKeyOn = null; // optional callback(voice, srcn) used by the song scanner
      // optional Map srcn -> { mem: Uint8Array(64K) of another song, start, loop, ratio, gain }:
      // notes keyed on with that source number read the other song's sample instead (pitch x ratio, volume x gain)
      this.swap = null;
      this.reset();
    }

    clearViz() { for (const b of this.viz) b.fill(0); }

    getState() {
      return {
        regs: this.regs.slice(), counter: this.counter, everyOther: this.everyOther, newKon: this.newKon,
        noise: this.noise, echoOffset: this.echoOffset, echoLength: this.echoLength, echoHistPos: this.echoHistPos,
        echoHistL: this.echoHistL.slice(), echoHistR: this.echoHistR.slice(),
        voices: this.voices.map((v) => ({
          hist: v.hist.slice(), block: v.block.slice(), blockPos: v.blockPos, header: v.header, brrAddr: v.brrAddr,
          p1: v.p1, p2: v.p2, interp: v.interp, env: v.env, hiddenEnv: v.hiddenEnv, envMode: v.envMode, konDelay: v.konDelay,
          swapSrc: v.swap ? v.swapSrc : -1,
        })),
      };
    }

    setState(s) {
      this.regs.set(s.regs);
      this.counter = s.counter; this.everyOther = s.everyOther; this.newKon = s.newKon; this.noise = s.noise;
      this.echoOffset = s.echoOffset; this.echoLength = s.echoLength; this.echoHistPos = s.echoHistPos;
      this.echoHistL.set(s.echoHistL); this.echoHistR.set(s.echoHistR);
      s.voices.forEach((vs, i) => {
        const v = this.voices[i];
        v.hist.set(vs.hist); v.block.set(vs.block);
        v.blockPos = vs.blockPos; v.header = vs.header; v.brrAddr = vs.brrAddr; v.p1 = vs.p1; v.p2 = vs.p2;
        v.interp = vs.interp; v.env = vs.env; v.hiddenEnv = vs.hiddenEnv; v.envMode = vs.envMode; v.konDelay = vs.konDelay;
        v.level = 0;
        const src = vs.swapSrc ?? -1;
        v.swapSrc = src;
        v.swap = src >= 0 && this.swap ? this.swap.get(src) || null : null;
        if (src >= 0 && !v.swap) { v.envMode = ENV_RELEASE; v.env = 0; } // the borrowed sample is gone: silence the note
      });
    }

    reset() {
      this.counter = 0;
      this.everyOther = 0;
      this.newKon = 0;
      this.noise = 0x4000;
      this.echoOffset = 0;
      this.echoLength = 0;
      this.echoHistPos = 0;
      this.echoHistL.fill(0);
      this.echoHistR.fill(0);
      for (const v of this.voices) {
        v.env = 0; v.hiddenEnv = 0; v.envMode = ENV_RELEASE; v.konDelay = 0;
        v.interp = 0; v.hist.fill(0); v.blockPos = 16; v.p1 = 0; v.p2 = 0; v.level = 0;
        v.swap = null; v.swapSrc = -1;
      }
    }

    load(regs) {
      this.reset();
      this.regs.set(regs.subarray(0, 128));
      // Voices playing at snapshot time cannot be resumed; wait for the next key-on.
      this.newKon = 0;
      this.regs[R_KON] = 0;
    }

    read(addr) { return this.regs[addr & 0x7F]; }

    write(addr, v) {
      addr &= 0x7F;
      this.regs[addr] = v;
      if (addr === R_KON) this.newKon = v;
      else if (addr === R_ENDX) this.regs[R_ENDX] = 0;
    }

    readCounter(rate) {
      return (this.counter + COUNTER_OFFSETS[rate]) % COUNTER_RATES[rate];
    }

    dirEntry(v, offset) {
      if (v.swap) return offset ? v.swap.loop : v.swap.start;
      const d = (this.regs[R_DIR] * 0x100 + this.regs[(v.index << 4) | 4] * 4 + offset) & 0xFFFF;
      return this.ram[d] | (this.ram[(d + 1) & 0xFFFF] << 8);
    }

    decodeBlock(v) {
      const ram = v.swap ? v.swap.mem : this.ram;
      const addr = v.brrAddr;
      const header = ram[addr];
      v.header = header;
      const shift = header >> 4;
      const filter = header & 0x0C;
      let p1 = v.p1, p2 = v.p2;
      for (let i = 0; i < 16; i++) {
        const byte = ram[(addr + 1 + (i >> 1)) & 0xFFFF];
        const nib = (i & 1) ? (byte & 0x0F) : (byte >> 4);
        let s = (nib ^ 8) - 8;
        s = (s << shift) >> 1;
        if (shift >= 0x0D) s = (s >> 25) << 11;
        const q2 = p2 >> 1;
        if (filter >= 8) {
          s += p1;
          s -= q2;
          if (filter === 8) { s += q2 >> 4; s += (p1 * -3) >> 6; }
          else { s += (p1 * -13) >> 7; s += (q2 * 3) >> 4; }
        } else if (filter) {
          s += p1 >> 1;
          s += (-p1) >> 5;
        }
        s = clamp16(s);
        s = s16(s * 2);
        v.block[i] = s;
        p2 = p1; p1 = s;
      }
      v.p1 = p1; v.p2 = p2;
      v.blockPos = 0;
    }

    nextBlock(v) {
      if (v.header & 1) { // end flag
        this.regs[R_ENDX] |= v.bit;
        v.brrAddr = this.dirEntry(v, 2);
        if (!(v.header & 2)) { v.envMode = ENV_RELEASE; v.env = 0; }
      } else {
        v.brrAddr = (v.brrAddr + 9) & 0xFFFF;
      }
      this.decodeBlock(v);
    }

    advance(v) {
      if (v.blockPos >= 16) this.nextBlock(v);
      const h = v.hist;
      h[0] = h[1]; h[1] = h[2]; h[2] = h[3];
      h[3] = v.block[v.blockPos++];
    }

    interpolate(v) {
      const o = (v.interp >> 4) & 0xFF;
      const h = v.hist;
      let out = (GAUSS[255 - o] * h[0]) >> 11;
      out += (GAUSS[511 - o] * h[1]) >> 11;
      out += (GAUSS[256 + o] * h[2]) >> 11;
      out = s16(out);
      out += (GAUSS[o] * h[3]) >> 11;
      return clamp16(out) & ~1;
    }

    runEnvelope(v) {
      let env = v.env;
      if (v.envMode === ENV_RELEASE) {
        env -= 8;
        if (env < 0) env = 0;
        v.env = env;
        return;
      }
      const base = v.index << 4;
      const adsr0 = this.regs[base | 5];
      let rate;
      let envData = this.regs[base | 6];
      if (adsr0 & 0x80) { // ADSR
        if (v.envMode >= ENV_DECAY) {
          env--;
          env -= env >> 8;
          rate = envData & 0x1F;
          if (v.envMode === ENV_DECAY) rate = ((adsr0 >> 3) & 0x0E) + 0x10;
        } else { // attack
          rate = (adsr0 & 0x0F) * 2 + 1;
          env += rate < 31 ? 0x20 : 0x400;
        }
      } else { // GAIN
        envData = this.regs[base | 7];
        const mode = envData >> 5;
        if (mode < 4) {
          env = envData * 0x10;
          rate = 31;
        } else {
          rate = envData & 0x1F;
          if (mode === 4) env -= 0x20;
          else if (mode < 6) { env--; env -= env >> 8; }
          else {
            env += 0x20;
            if (mode > 6 && (v.hiddenEnv >>> 0) >= 0x600) env += 0x8 - 0x20;
          }
        }
      }
      if ((env >> 8) === (envData >> 5) && v.envMode === ENV_DECAY) v.envMode = ENV_SUSTAIN;
      v.hiddenEnv = env;
      if ((env >>> 0) > 0x7FF) {
        env = env < 0 ? 0 : 0x7FF;
        if (v.envMode === ENV_ATTACK) v.envMode = ENV_DECAY;
      }
      if (this.readCounter(rate) === 0) v.env = env;
    }

    // Generate one stereo sample; writes into out[0], out[1]
    sample(out) {
      const regs = this.regs;
      const ram = this.ram;

      if (--this.counter < 0) this.counter = COUNTER_RANGE - 1;

      this.everyOther ^= 1;
      let kon = 0, koff = 0;
      if (this.everyOther) {
        kon = this.newKon;
        this.newKon = 0;
        koff = regs[R_KOFF];
      }

      const flg = regs[R_FLG];
      if (this.readCounter(flg & 0x1F) === 0) {
        const fb = (this.noise << 13) ^ (this.noise << 14);
        this.noise = (fb & 0x4000) ^ (this.noise >> 1);
      }

      const pmon = regs[R_PMON], non = regs[R_NON], eon = regs[R_EON];
      let mainL = 0, mainR = 0, echoL = 0, echoR = 0;
      let prevOut = 0;
      const vp = this.vizPos & (VIZ_SIZE - 1);
      this.vizPos++;

      for (let i = 0; i < 8; i++) {
        const v = this.voices[i];
        const base = i << 4;
        let pitch = ((regs[base | 3] & 0x3F) << 8) | regs[base | 2];
        if (v.swap && v.swap.ratio !== 1) pitch = Math.min(0x3FFF, Math.round(pitch * v.swap.ratio));
        if (i > 0 && (pmon & v.bit)) pitch += ((prevOut >> 5) * pitch) >> 10;

        if (v.konDelay > 0) {
          if (v.konDelay === 5) {
            const src = regs[base | 4];
            v.swap = this.swap ? this.swap.get(src) || null : null;
            v.swapSrc = src;
            v.brrAddr = this.dirEntry(v, 0);
            v.hist.fill(0);
            this.decodeBlock(v);
            regs[R_ENDX] &= ~v.bit;
          }
          v.env = 0; v.hiddenEnv = 0;
          v.interp = 0;
          v.konDelay--;
          pitch = 0;
        }

        let output = this.interpolate(v);
        if (v.swap && v.swap.gain !== 1) output = clamp16(Math.round(output * v.swap.gain));
        if (non & v.bit) output = s16(this.noise * 2);
        output = ((output * v.env) >> 11) & ~1;

        regs[base | 8] = v.env >> 4;
        regs[base | 9] = (output >> 8) & 0xFF;

        if (flg & 0x80) { v.envMode = ENV_RELEASE; v.env = 0; }
        if (this.everyOther) {
          if (koff & v.bit) v.envMode = ENV_RELEASE;
          if (kon & v.bit) {
            v.konDelay = 5; v.envMode = ENV_ATTACK;
            if (this.onKeyOn) this.onKeyOn(i, regs[base | 4], this.vizPos - 1);
          }
        }
        if (v.konDelay === 0) this.runEnvelope(v);

        prevOut = output;
        this.viz[i][vp] = output;

        let g = this.gain[i];
        if (this.instGain) { const ig = this.instGain.get(regs[base | 4]); if (ig !== undefined) g = ig; }
        if ((this.muteMask & v.bit) || g <= 0) {
          v.level = 0;
        } else {
          let l = (output * s8(regs[base | 0])) >> 7;
          let r = (output * s8(regs[base | 1])) >> 7;
          if (g !== 1) { l = (l * g) | 0; r = (r * g) | 0; }
          mainL = clamp16(mainL + l);
          mainR = clamp16(mainR + r);
          if (eon & v.bit) {
            echoL = clamp16(echoL + l);
            echoR = clamp16(echoR + r);
          }
          const lv = Math.max(Math.abs(l), Math.abs(r));
          if (lv > v.level) v.level = lv;
        }

        // advance sample position
        if (pitch > 0) {
          let pos = (v.interp & 0x3FFF) + pitch;
          if (pos > 0x7FFF) pos = 0x7FFF;
          while (pos >= 0x1000) { pos -= 0x1000; this.advance(v); }
          v.interp = pos;
        }
      }

      // ---- echo ----
      if (this.echoOffset === 0) this.echoLength = (regs[R_EDL] & 0x0F) * 0x800;
      const ptr = (regs[R_ESA] * 0x100 + this.echoOffset) & 0xFFFF;
      this.echoOffset += 4;
      if (this.echoOffset >= this.echoLength) this.echoOffset = 0;

      const hp = (this.echoHistPos + 1) & 7;
      this.echoHistPos = hp;
      this.echoHistL[hp] = s16(ram[ptr] | (ram[(ptr + 1) & 0xFFFF] << 8)) >> 1;
      this.echoHistR[hp] = s16(ram[(ptr + 2) & 0xFFFF] | (ram[(ptr + 3) & 0xFFFF] << 8)) >> 1;

      let firL = 0, firR = 0;
      for (let k = 0; k < 7; k++) {
        const c = s8(regs[(k << 4) | 0x0F]);
        const idx = (hp + 1 + k) & 7;
        firL += (this.echoHistL[idx] * c) >> 6;
        firR += (this.echoHistR[idx] * c) >> 6;
      }
      firL = s16(firL); firR = s16(firR);
      const c7 = s8(regs[0x7F]);
      firL = clamp16(firL + ((this.echoHistL[hp] * c7) >> 6));
      firR = clamp16(firR + ((this.echoHistR[hp] * c7) >> 6));

      const mainOutL = s16((mainL * s8(regs[R_MVOLL])) >> 7);
      const mainOutR = s16((mainR * s8(regs[R_MVOLR])) >> 7);
      let outL = clamp16(mainOutL + ((firL * s8(regs[R_EVOLL])) >> 7));
      let outR = clamp16(mainOutR + ((firR * s8(regs[R_EVOLR])) >> 7));

      if (!(flg & 0x20)) {
        const efb = s8(regs[R_EFB]);
        const inL = clamp16(echoL + ((firL * efb) >> 7)) & ~1;
        const inR = clamp16(echoR + ((firR * efb) >> 7)) & ~1;
        ram[ptr] = inL & 0xFF; ram[(ptr + 1) & 0xFFFF] = (inL >> 8) & 0xFF;
        ram[(ptr + 2) & 0xFFFF] = inR & 0xFF; ram[(ptr + 3) & 0xFFFF] = (inR >> 8) & 0xFF;
      }

      if (flg & 0x40) { outL = 0; outR = 0; }
      out[0] = outL;
      out[1] = outR;
    }
  }

  const api = { DSP, VIZ_SIZE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SPCDSP = api;
})(typeof window !== 'undefined' ? window : globalThis);
