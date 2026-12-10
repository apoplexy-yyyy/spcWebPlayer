// PSF1 (PlayStation Sound Format) loader and player wrapper.
(function (global) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const { PSX, SAMPLE_RATE } = isNode ? require('./psx.js') : global.PSFPSX;
  const { VOICES, VIZ_SIZE } = isNode ? require('./spu.js') : global.PSFSPU;
  const tr = (k, v) => (global.I18N ? global.I18N.t(k, v) : k);

  const SNAP_INTERVAL = SAMPLE_RATE * 10; // save the whole state every 10 s for seeking

  async function inflate(bytes) {
    if (isNode) return new Uint8Array(require('zlib').inflateSync(bytes));
    const ds = new DecompressionStream('deflate');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function decode(bytes, utf8) {
    try {
      return new TextDecoder(utf8 ? 'utf-8' : 'shift_jis').decode(bytes);
    } catch (e) {
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return s;
    }
  }

  function parseTags(bytes) {
    const tags = {};
    if (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== '[TAG]') return tags;
    const body = bytes.subarray(5);
    let latin = '';
    for (const b of body) latin += String.fromCharCode(b);
    const utf8 = /(^|\n)\s*utf8\s*=\s*1/i.test(latin);
    const text = decode(body, utf8);
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([^=]+?)\s*=\s*(.*?)\s*$/.exec(line);
      if (!m) continue;
      const key = m[1].toLowerCase();
      tags[key] = key in tags ? tags[key] + '\n' + m[2] : m[2];
    }
    return tags;
  }

  // Parse "h:mm:ss.sss", "m:ss", or seconds
  function parseTime(s) {
    if (!s) return 0;
    const parts = String(s).trim().replace(',', '.').split(':').map(parseFloat);
    if (parts.some(isNaN)) return 0;
    return parts.reduce((acc, x) => acc * 60 + x, 0);
  }

  async function parsePSF(buffer) {
    const u8 = new Uint8Array(buffer);
    if (u8.length < 16 || u8[0] !== 0x50 || u8[1] !== 0x53 || u8[2] !== 0x46) throw new Error(tr('PSF ファイルではありません'));
    if (u8[3] !== 0x01) throw new Error(tr('PlayStation 用の PSF（PSF1）ではありません'));
    const dv = new DataView(buffer instanceof ArrayBuffer ? buffer : u8.buffer, u8.byteOffset);
    const resSize = dv.getUint32(4, true), compSize = dv.getUint32(8, true);
    const exeStart = 16 + resSize;
    const exe = compSize ? await inflate(u8.subarray(exeStart, exeStart + compSize)) : null;
    const tags = parseTags(u8.subarray(exeStart + compSize));
    return { exe, tags };
  }

  // Resolve a PSF and its _lib chain into a RAM image.
  // getFile(name) returns an ArrayBuffer (or null) for a library file name.
  async function buildImage(mainBuffer, getFile) {
    const ram = new Uint8Array(0x200000);
    let topTags = null;
    let region = '';

    function loadExe(exe) {
      if (!exe || exe.length < 0x800) return null;
      const dv = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
      const pc = dv.getUint32(0x10, true), gp = dv.getUint32(0x14, true);
      const tAddr = dv.getUint32(0x18, true), tSize = dv.getUint32(0x1c, true);
      const sAddr = dv.getUint32(0x30, true), sSize = dv.getUint32(0x34, true);
      const data = exe.subarray(0x800, 0x800 + Math.min(tSize, exe.length - 0x800));
      const dst = tAddr & 0x1fffff;
      ram.set(data.subarray(0, Math.max(0, Math.min(data.length, ram.length - dst))), dst);
      let reg = '';
      for (let i = 0x4c; i < Math.min(exe.length, 0x800); i++) { if (!exe[i]) break; reg += String.fromCharCode(exe[i]); }
      if (reg && !region) region = reg;
      return { pc, gp, sp: sAddr ? (sAddr + sSize) >>> 0 : 0 };
    }

    async function load(buffer, depth, name) {
      if (depth > 10) throw new Error(tr('ライブラリの参照が深すぎます'));
      const p = await parsePSF(buffer);
      if (depth === 0) topTags = p.tags;
      let regs = null;
      if (p.tags._lib) {
        const lb = await getFile(p.tags._lib);
        if (!lb) throw Object.assign(new Error(tr('「{name}」が必要です。同じフォルダの {name} も一緒にドロップしてください', { name: p.tags._lib })), { missing: p.tags._lib });
        regs = await load(lb, depth + 1, p.tags._lib);
      }
      const own = loadExe(p.exe);
      if (!regs) regs = own;
      for (let n = 2; n <= 9; n++) {
        const lib = p.tags['_lib' + n];
        if (!lib) continue;
        const lb = await getFile(lib);
        if (!lb) throw Object.assign(new Error(tr('「{name}」が必要です。同じフォルダの {name} も一緒にドロップしてください', { name: lib })), { missing: lib });
        await load(lb, depth + 1, lib);
      }
      return regs;
    }

    const regs = await load(mainBuffer, 0, '');
    if (!regs) throw new Error(tr('演奏プログラムが入っていません'));
    const t = topTags || {};
    const vol = parseFloat(t.volume);
    return {
      ram, pc: regs.pc, gp: regs.gp, sp: regs.sp || 0x801ffff0,
      pal: /europe/i.test(region),
      tags: t,
      info: {
        title: t.title || '', game: t.game || '', artist: t.artist || '', year: t.year || '',
        copyright: t.copyright || '', psfby: t.psfby || '', comment: t.comment || '',
        lengthSec: parseTime(t.length), fadeSec: t.fade !== undefined ? parseTime(t.fade) : 0,
        volume: isFinite(vol) && vol > 0 ? vol : 1,
      },
    };
  }

  // State save/load: everything except the image is plain data
  function cloneState(obj) { return (typeof structuredClone === 'function') ? structuredClone(obj) : JSON.parse(JSON.stringify(obj)); }

  class PSFEmu {
    // opts.viz: keep per-voice output history for the FFT view
    constructor(image, opts = {}) {
      this.image = image;
      this.viz = opts.viz ? Array.from({ length: VOICES }, () => new Int16Array(VIZ_SIZE)) : null;
      this.snaps = [];
      this.tmp = new Int32Array(2);
      this.muteMask = 0;
      this.gains = new Float32Array(24).fill(1);
      this.instGain = null;
      this.reset();
    }

    reset() {
      const im = this.image;
      const psx = new PSX();
      psx.ram.set(im.ram);
      psx.pal = im.pal;
      psx.pc = im.pc | 0; psx.npc = (im.pc + 4) | 0;
      psx.r[28] = im.gp | 0;
      psx.r[29] = im.sp | 0; psx.r[30] = im.sp | 0;
      psx.r[31] = 0x80001000 | 0;
      psx.spu.muteMask = this.muteMask;
      psx.spu.gain.set(this.gains);
      psx.spu.viz = this.viz;
      psx.spu.instGain = this.instGain;
      this.psx = psx;
      this.samplesPlayed = 0;
      if (!this.snaps[0]) this.snaps[0] = this.saveState();
    }

    get spu() { return this.psx.spu; }
    get info() { return this.image.info; }

    // Seconds of the song covered by consecutive snapshots from the start
    get snapshotSeconds() {
      let k = 0;
      while (this.snaps[k + 1]) k++;
      return (k * SNAP_INTERVAL) / SAMPLE_RATE;
    }

    restart() { this.loadState(this.snaps[0]); }

    setMuteMask(mask) { this.muteMask = mask; this.psx.spu.muteMask = mask; }
    setGains(g) { this.gains.set(g); this.psx.spu.gain.set(g); }
    setInstGains(map) { this.instGain = map; this.psx.spu.instGain = map; }
    voiceSrc(i) { return this.psx.spu.v[i].src; }

    saveState() {
      const psx = this.psx;
      return cloneState({ psx: Object.assign({}, psx, { spu: null }), spu: Object.assign({}, psx.spu, { viz: null, onKeyOn: null, instGain: null }), samples: this.samplesPlayed });
    }

    loadState(s) {
      const c = cloneState(s);
      const psx = new PSX();
      Object.assign(psx.spu, c.spu);
      psx.spu.v = c.spu.v.map((vv, i) => Object.assign(psx.spu.v[i], vv));
      const spu = psx.spu;
      Object.assign(psx, c.psx);
      psx.spu = spu;
      spu.muteMask = this.muteMask;
      spu.gain.set(this.gains);
      spu.viz = this.viz;
      spu.instGain = this.instGain;
      this.psx = psx;
      this.samplesPlayed = c.samples;
    }

    // Jump close to `target` (samples) using saved snapshots; returns the new position
    prepareSeek(target) {
      let k = Math.min(Math.floor(target / SNAP_INTERVAL), this.snaps.length - 1);
      while (k > 0 && !this.snaps[k]) k--;
      const pos = k * SNAP_INTERVAL;
      if (target < this.samplesPlayed || pos > this.samplesPlayed) this.loadState(this.snaps[k]);
      return this.samplesPlayed;
    }

    // Emulate silently toward `target`; returns true when reached
    seekStep(target, maxSamples) {
      const n = Math.min(maxSamples, target - this.samplesPlayed);
      if (n > 0) this.renderFloat(null, null, n);
      return this.samplesPlayed >= target;
    }

    renderFloat(left, right, count, offset = 0) {
      const psx = this.psx, tmp = this.tmp;
      const vol = this.image.info.volume / 32768;
      for (let i = 0; i < count; i++) {
        if (this.samplesPlayed % SNAP_INTERVAL === 0) {
          const k = this.samplesPlayed / SNAP_INTERVAL;
          if (!this.snaps[k]) this.snaps[k] = this.saveState();
        }
        psx.sample(tmp);
        if (left) {
          left[offset + i] = tmp[0] * vol;
          right[offset + i] = tmp[1] * vol;
        }
        this.samplesPlayed++;
      }
    }
  }

  const api = { PSFEmu, parsePSF, buildImage, parseTime, SAMPLE_RATE, SNAP_INTERVAL };
  if (isNode) module.exports = api;
  else global.PSF = api;
})(typeof window !== 'undefined' ? window : globalThis);
