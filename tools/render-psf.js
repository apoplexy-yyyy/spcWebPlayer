// Render a PSF to WAV and print diagnostics:
//   node tools/render-psf.js in.psf [out.wav] [seconds]
const fs = require('fs');
const path = require('path');
const { PSFEmu, buildImage, SAMPLE_RATE } = require('../js/psf/psf.js');

(async () => {
  const [inFile, outFile, secArg] = process.argv.slice(2);
  const dir = path.dirname(inFile);
  const getFile = async (name) => {
    const want = name.toLowerCase();
    const f = fs.readdirSync(dir).find((x) => x.toLowerCase() === want);
    if (!f) return null;
    const b = fs.readFileSync(path.join(dir, f));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  };
  const b = fs.readFileSync(inFile);
  const image = await buildImage(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), getFile);
  console.log('info', image.info, 'pc', (image.pc >>> 0).toString(16), 'sp', (image.sp >>> 0).toString(16), 'pal', image.pal);
  const emu = new PSFEmu(image);
  const sec = parseFloat(secArg || '20');
  const total = Math.floor(sec * SAMPLE_RATE);
  const L = new Float32Array(total), R = new Float32Array(total);
  const t0 = Date.now();
  const voiceActive = new Float64Array(24);
  const chunk = SAMPLE_RATE;
  for (let off = 0; off < total; off += chunk) {
    const n = Math.min(chunk, total - off);
    emu.renderFloat(L, R, n, off);
    let s = 0, peak = 0;
    for (let i = off; i < off + n; i++) { s += L[i] * L[i]; peak = Math.max(peak, Math.abs(L[i])); }
    const spu = emu.spu;
    const act = spu.v.map((v) => (v.phase ? 1 : 0)).join('');
    spu.v.forEach((v, i) => { voiceActive[i] += v.level; v.level = 0; });
    const p = emu.psx;
    console.log(`t=${(off / SAMPLE_RATE).toFixed(0)}s rms=${Math.sqrt(s / n).toFixed(4)} peak=${peak.toFixed(3)} voices=${act} pc=${(p.pc >>> 0).toString(16)} imask=${p.imask.toString(16)} sr=${(p.sr >>> 0).toString(16)} spucnt=${spu.spucnt.toString(16)}`);
  }
  const el = (Date.now() - t0) / 1000;
  console.log(`speed ${(sec / el).toFixed(1)}x realtime`);
  console.log('unknown BIOS calls', emu.psx.k.unknown, 'events', emu.psx.k.events.length, 'intrp', emu.psx.k.intrp.map((q) => q.length), 'jmpInt', emu.psx.k.jmpInt.toString(16));
  if (outFile) {
    const buf = Buffer.alloc(44 + total * 4);
    buf.write('RIFF', 0); buf.writeUInt32LE(36 + total * 4, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(SAMPLE_RATE, 24);
    buf.writeUInt32LE(SAMPLE_RATE * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(total * 4, 40);
    for (let i = 0; i < total; i++) {
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[i] * 32767))), 44 + i * 4);
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[i] * 32767))), 46 + i * 4);
    }
    fs.writeFileSync(outFile, buf);
  }
})().catch((e) => { console.error(e); process.exit(1); });
