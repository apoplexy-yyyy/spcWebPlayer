// Web Worker: pre-computes the song (snapshots, loop point, piano-roll data) off the main thread.
importScripts(...['timbre.js', 'smp.js', 'dsp.js', 'spc.js', 'scan.js'].map((f) => f + self.location.search));

let scanner = null;
let sent = 0;

self.onmessage = (e) => {
  if (e.data.type === 'start') {
    scanner = new self.SPCScan.SongScanner(e.data.buffer);
    sent = 0;
    run();
  } else if (e.data.type === 'samples') {
    // only which samples the song plays (first `sec` seconds), for borrowing them in another song
    const sc = new self.SPCScan.SongScanner(e.data.buffer);
    const end = e.data.sec * self.SPC.SAMPLE_RATE;
    while (!sc.step(self.SPC.SAMPLE_RATE) && sc.position < end) { /* keep going */ }
    const out = self.SPCScan.sampleSummary(sc);
    self.postMessage({ type: 'samples', mem: out.mem, list: out.list }, [out.mem.buffer]);
  }
};

function run() {
  let result = null;
  const t0 = Date.now();
  while (!result && Date.now() - t0 < 150) result = scanner.step(self.SPC.SAMPLE_RATE);
  const snaps = scanner.snapshotsFrom(sent);
  if (snaps.length) sent = snaps[snaps.length - 1].k + 1;
  const roll = scanner.takeRoll();
  self.postMessage({ pos: scanner.position, snaps, roll, result }, [roll.data.buffer]);
  if (!result) setTimeout(run, 0);
}
