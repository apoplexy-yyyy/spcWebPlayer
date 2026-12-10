// Web Worker: pre-computes the song (snapshots, loop point, piano-roll data) off the main thread.
importScripts(...['timbre.js', 'smp.js', 'dsp.js', 'spc.js', 'scan.js'].map((f) => f + self.location.search));

let scanner = null;
let sent = 0;

self.onmessage = (e) => {
  if (e.data.type === 'start') {
    scanner = new self.SPCScan.SongScanner(e.data.buffer);
    sent = 0;
    run();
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
