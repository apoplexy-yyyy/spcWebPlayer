// Renders an SPC to WAV for testing.
// Usage: node tools/render-wav.js in.spc out.wav [seconds] [muteMask]
const fs = require('fs');
const { SPCEmu, SAMPLE_RATE } = require('../js/spc.js');

const [, , input, output, secArg, maskArg] = process.argv;
const seconds = parseFloat(secArg || '10');
const emu = new SPCEmu(fs.readFileSync(input));
emu.setMuteMask(parseInt(maskArg || '0', 16));
console.log('info:', emu.info);

const n = Math.floor(seconds * SAMPLE_RATE);
const L = new Float32Array(n), R = new Float32Array(n);
const t0 = Date.now();
emu.renderFloat(L, R, n);
const ms = Date.now() - t0;
let peak = 0, sum = 0;
for (let i = 0; i < n; i++) { peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); sum += L[i] * L[i]; }
console.log(`rendered ${seconds}s in ${ms}ms (${(seconds * 1000 / ms).toFixed(1)}x realtime), peak=${peak.toFixed(3)} rms=${Math.sqrt(sum / n).toFixed(4)}`);

if (output) {
  const buf = Buffer.alloc(44 + n * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 4, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SAMPLE_RATE, 24); buf.writeUInt32LE(SAMPLE_RATE * 4, 28); buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 4, 40);
  for (let i = 0; i < n; i++) {
    buf.writeInt16LE(Math.round(L[i] * 32767), 44 + i * 4);
    buf.writeInt16LE(Math.round(R[i] * 32767), 46 + i * 4);
  }
  fs.writeFileSync(output, buf);
  console.log('wrote', output);
}
