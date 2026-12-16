// SPC file parser + emulator wrapper
(function (global) {
  'use strict';
  const tr = (k) => (self.I18N ? self.I18N.t(k) : k);

  const SMP = (typeof module !== 'undefined' && module.exports) ? require('./smp.js').SMP : global.SPCSMP.SMP;
  const DSP = (typeof module !== 'undefined' && module.exports) ? require('./dsp.js').DSP : global.SPCDSP.DSP;

  const SAMPLE_RATE = 32000;
  const CYCLES_PER_SAMPLE = 32; // 1.024 MHz / 32 kHz
  const SNAP_INTERVAL = SAMPLE_RATE * 5; // save emulator state every 5 s for fast seeking

  let sjisDecoder = null;
  function decodeText(bytes) {
    let end = bytes.indexOf(0);
    if (end < 0) end = bytes.length;
    const b = bytes.subarray(0, end);
    try {
      if (!sjisDecoder && typeof TextDecoder !== 'undefined') sjisDecoder = new TextDecoder('shift_jis');
      if (sjisDecoder) return sjisDecoder.decode(b).trim();
    } catch (e) { /* fall through */ }
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return s.trim();
  }

  function isTextNumber(bytes) {
    for (let i = 0; i < bytes.length; i++) {
      const c = bytes[i];
      if (c === 0) continue;
      if (c < 0x30 || c > 0x39) return false;
    }
    return true;
  }

  function asciiNumber(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i++) if (bytes[i] >= 0x30 && bytes[i] <= 0x39) s += String.fromCharCode(bytes[i]);
    return s ? parseInt(s, 10) : 0;
  }

  function parseSPC(buffer) {
    const u8 = new Uint8Array(buffer);
    if (u8.length < 0x10180) throw new Error(tr('ファイルサイズが小さすぎます（SPCファイルではありません）'));
    const sig = String.fromCharCode.apply(null, u8.subarray(0, 27));
    if (sig !== 'SNES-SPC700 Sound File Data') throw new Error(tr('SPCファイルのヘッダーが不正です'));

    const info = {
      title: '', game: '', dumper: '', comment: '', artist: '',
      lengthSec: 0, fadeMs: 0,
    };
    if (u8[0x23] === 26) {
      info.title = decodeText(u8.subarray(0x2E, 0x4E));
      info.game = decodeText(u8.subarray(0x4E, 0x6E));
      info.dumper = decodeText(u8.subarray(0x6E, 0x7E));
      info.comment = decodeText(u8.subarray(0x7E, 0x9E));
      const secBytes = u8.subarray(0xA9, 0xAC);
      const fadeBytes = u8.subarray(0xAC, 0xB1);
      const textFormat = isTextNumber(secBytes) && isTextNumber(fadeBytes) && (u8[0xB0] === 0 || isTextNumber(u8.subarray(0xB0, 0xB1)));
      if (textFormat) {
        info.lengthSec = asciiNumber(secBytes);
        info.fadeMs = asciiNumber(fadeBytes);
        info.artist = decodeText(u8.subarray(0xB1, 0xD1));
      } else {
        info.lengthSec = u8[0xA9] | (u8[0xAA] << 8) | (u8[0xAB] << 16);
        info.fadeMs = u8[0xAC] | (u8[0xAD] << 8) | (u8[0xAE] << 16) | (u8[0xAF] << 24);
        info.artist = decodeText(u8.subarray(0xB0, 0xD0));
      }
      if (info.lengthSec > 3600) info.lengthSec = 0;
      if (info.fadeMs > 60000) info.fadeMs = 0;
    }
    return { u8, info };
  }

  class SPCEmu {
    constructor(buffer) {
      const { u8, info } = parseSPC(buffer);
      this.info = info;
      this.data = u8;
      this.tmp = new Int32Array(2);
      this.snaps = []; // snaps[k] = state at sample k * SNAP_INTERVAL (emulation is deterministic)
      this.restart();
    }

    saveState() {
      return {
        ram: this.smp.ram.slice(),
        smp: this.smp.getState(),
        dsp: this.dsp.getState(),
        samplesPlayed: this.samplesPlayed,
      };
    }

    loadState(s) {
      this.smp.ram.set(s.ram);
      this.smp.setState(s.smp);
      this.dsp.setState(s.dsp);
      this.samplesPlayed = s.samplesPlayed;
      this.dsp.vizPos = s.samplesPlayed;
      this.dsp.clearViz();
    }

    // Choose the best starting point for reaching `target` (in samples).
    prepareSeek(target) {
      const cur = this.samplesPlayed;
      let k = Math.min(Math.floor(target / SNAP_INTERVAL), this.snaps.length - 1);
      while (k > 0 && !this.snaps[k]) k--;
      const snapPos = k * SNAP_INTERVAL;
      if (cur <= target && cur >= snapPos) return; // continuing from here is fastest
      this.loadState(this.snaps[k]);
    }

    // Emulate up to `maxSamples` towards `target` without output. Returns true when reached.
    seekStep(target, maxSamples) {
      const n = Math.min(target - this.samplesPlayed, maxSamples);
      if (n > 0) this.renderFloat(null, null, n);
      return this.samplesPlayed >= target;
    }

    get snapshotSeconds() {
      return ((this.snaps.length - 1) * SNAP_INTERVAL) / SAMPLE_RATE;
    }

    restart() {
      const u8 = this.data;
      const smp = new SMP();
      const dsp = new DSP(smp.ram);
      smp.dsp = dsp;
      const ram = smp.ram;
      ram.set(u8.subarray(0x100, 0x10100));
      if (u8.length >= 0x10200) ram.set(u8.subarray(0x101C0, 0x10200), 0xFFC0);
      dsp.load(u8.subarray(0x10100, 0x10180));

      smp.pc = u8[0x25] | (u8[0x26] << 8);
      smp.a = u8[0x27]; smp.x = u8[0x28]; smp.y = u8[0x29];
      smp.setPSW(u8[0x2A]);
      smp.sp = u8[0x2B];
      smp.loadIO(
        ram[0xF1], ram[0xF2],
        [ram[0xF4], ram[0xF5], ram[0xF6], ram[0xF7]],
        [ram[0xFA], ram[0xFB], ram[0xFC]],
        [ram[0xFD], ram[0xFE], ram[0xFF]]
      );
      const mute = this.dsp ? this.dsp.muteMask : 0;
      if (this.dsp) { dsp.gain.set(this.dsp.gain); dsp.instGain = this.dsp.instGain; dsp.swap = this.dsp.swap; }
      this.smp = smp;
      this.dsp = dsp;
      dsp.muteMask = mute;
      this.samplesPlayed = 0;
      if (!this.snaps[0]) this.snaps[0] = this.saveState();
    }

    setMuteMask(mask) { this.dsp.muteMask = mask & 0xFF; }
    setGains(gains) { this.dsp.gain.set(gains); }
    setInstGains(map) { this.dsp.instGain = map; }
    setSwaps(map) { this.dsp.swap = map && map.size ? map : null; }
    voiceSrc(i) { return this.dsp.regs[(i << 4) | 4]; }

    // Fill two Float32 arrays with `count` samples at 32 kHz (pass null to discard output)
    renderFloat(left, right, count, offset = 0) {
      const smp = this.smp, dsp = this.dsp, tmp = this.tmp;
      for (let i = 0; i < count; i++) {
        if (this.samplesPlayed % SNAP_INTERVAL === 0) {
          const k = this.samplesPlayed / SNAP_INTERVAL;
          if (!this.snaps[k]) this.snaps[k] = this.saveState();
        }
        smp.run(CYCLES_PER_SAMPLE);
        dsp.sample(tmp);
        if (left) {
          left[offset + i] = tmp[0] / 32768;
          right[offset + i] = tmp[1] / 32768;
        }
        this.samplesPlayed++;
      }
    }
  }

  const api = { SPCEmu, parseSPC, SAMPLE_RATE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.SPC = api;
})(typeof window !== 'undefined' ? window : globalThis);
