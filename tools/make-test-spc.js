// Generates samples/test.spc: 8 voices, each a different note (C4..C5),
// played as an arpeggio then a chord, with echo enabled.
// Usage: node tools/make-test-spc.js
const fs = require('fs');
const path = require('path');

const file = new Uint8Array(0x10200);
const hdr = 'SNES-SPC700 Sound File Data v0.30';
for (let i = 0; i < hdr.length; i++) file[i] = hdr.charCodeAt(i);
file[0x21] = 26; file[0x22] = 26; file[0x23] = 26; file[0x24] = 30;
// registers
file[0x25] = 0x00; file[0x26] = 0x02; // PC = $0200
file[0x27] = 0; file[0x28] = 0; file[0x29] = 0; file[0x2A] = 0x02; file[0x2B] = 0xEF;
const putText = (off, len, s) => { for (let i = 0; i < Math.min(len, s.length); i++) file[off + i] = s.charCodeAt(i); };
putText(0x2E, 32, 'Channel Test');
putText(0x4E, 32, 'spcWebPlayer');
putText(0xA9, 3, '30');
putText(0xAC, 5, '3000');
putText(0xB1, 32, 'Test Generator');

const RAM = 0x100;
const ram = (addr, bytes) => bytes.forEach((b, i) => { file[RAM + addr + i] = b; });

// Program at $0200
ram(0x0200, [
  0x8F, 0x50, 0xFA,       // MOV $FA,#$50   timer0 = 100 Hz
  0x8F, 0x01, 0xF1,       // MOV $F1,#$01   enable timer0
  // intro: chord on voices 1,3,5 for 1 second (played once)
  0x8F, 0x4C, 0xF2,       // MOV $F2,#$4C (KON)
  0x8F, 0x15, 0xF3,       // MOV $F3,#$15
  0xCD, 0x64,             // MOV X,#100
  // wait0:
  0xEB, 0xFD,             // MOV Y,$FD
  0xF0, 0xFC,             // BEQ wait0
  0x1D,                   // DEC X
  0xD0, 0xF9,             // BNE wait0
  0xE8, 0x01,             // MOV A,#$01
  // loop:
  0x8F, 0x4C, 0xF2,       // MOV $F2,#$4C (KON)
  0xC4, 0xF3,             // MOV $F3,A
  0xCD, 0x0F,             // MOV X,#15
  // wait:
  0xEB, 0xFD,             // MOV Y,$FD
  0xF0, 0xFC,             // BEQ wait
  0x1D,                   // DEC X
  0xD0, 0xF9,             // BNE wait
  0x1C,                   // ASL A
  0xD0, 0xEF,             // BNE loop
  0xE8, 0xFF,             // MOV A,#$FF
  0x8F, 0x4C, 0xF2,       // MOV $F2,#$4C
  0xC4, 0xF3,             // MOV $F3,A
  0xCD, 0x50,             // MOV X,#80
  // wait2:
  0xEB, 0xFD,             // MOV Y,$FD
  0xF0, 0xFC,             // BEQ wait2
  0x1D,                   // DEC X
  0xD0, 0xF9,             // BNE wait2
  0xE8, 0x01,             // MOV A,#$01
  0x2F, 0xDB,             // BRA loop
]);

// Sample directory at $0300: sample 0 -> $0400, loop $0400
ram(0x0300, [0x00, 0x04, 0x00, 0x04]);

// BRR sine, 32 samples (2 blocks), shift 11
const nibbles = [];
for (let i = 0; i < 32; i++) {
  let n = Math.round(Math.sin((2 * Math.PI * i) / 32) * 7);
  nibbles.push(n & 0x0F);
}
const brr = [];
for (let b = 0; b < 2; b++) {
  brr.push(b === 1 ? 0xB3 : 0xB0);
  for (let i = 0; i < 8; i++) brr.push((nibbles[b * 16 + i * 2] << 4) | nibbles[b * 16 + i * 2 + 1]);
}
ram(0x0400, brr);

// DSP registers
const dsp = new Uint8Array(128);
const notes = [261.63, 293.66, 329.63, 349.23, 392.0, 440.0, 493.88, 523.25];
notes.forEach((f, v) => {
  const pitch = Math.round((f / 1000) * 4096); // 32-sample loop: pitch 0x1000 = 1000 Hz
  const b = v << 4;
  dsp[b + 0] = 0x28; dsp[b + 1] = 0x28;            // volume
  dsp[b + 2] = pitch & 0xFF; dsp[b + 3] = pitch >> 8;
  dsp[b + 4] = 0;                                   // SRCN
  dsp[b + 5] = 0xFE;                                // ADSR1: enable, decay 7, attack 14
  dsp[b + 6] = 0x6F;                                // ADSR2: SL 3, SR 15
});
dsp[0x0C] = 0x7F; dsp[0x1C] = 0x7F;   // MVOL
dsp[0x2C] = 0x20; dsp[0x3C] = 0x20;   // EVOL
dsp[0x6C] = 0x00;                     // FLG
dsp[0x0D] = 0x40;                     // EFB
dsp[0x4D] = 0xFF;                     // EON
dsp[0x5D] = 0x03;                     // DIR = $0300
dsp[0x6D] = 0x60;                     // ESA = $6000
dsp[0x7D] = 0x02;                     // EDL = 2 (4KB)
dsp[0x0F] = 0x7F;                     // FIR C0
file.set(dsp, 0x10100);

// I/O shadow in RAM
file[RAM + 0xF1] = 0x00;

const out = path.join(__dirname, '..', 'samples', 'test.spc');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, file);
console.log('wrote', out);
