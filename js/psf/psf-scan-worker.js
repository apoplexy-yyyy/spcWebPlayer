// Web Worker: pre-computes a PSF song (snapshots, loop point, piano-roll data) off the main thread.
importScripts(...['../timbre.js', 'spu.js', 'psx.js', 'psf.js', 'psf-scan.js'].map((f) => f + self.location.search));

let scanner = null;
let sent = 0;

self.onmessage = (e) => {
  if (e.data.type === 'start') {
    scanner = new self.PSFScan.PSFScanner(e.data.image);
    sent = 0;
    run();
  }
};

function run() {
  let result = null;
  const t0 = Date.now();
  while (!result && Date.now() - t0 < 150) result = scanner.step(self.PSF.SAMPLE_RATE / 4);
  const snaps = scanner.snapshotsFrom(sent);
  if (snaps.length) sent = snaps[snaps.length - 1].k + 1;
  // the worker keeps no use for its own snapshots once sent
  for (const s of snaps) if (s.k > 0) scanner.emu.snaps[s.k] = true;
  const roll = scanner.takeRoll();
  self.postMessage({ pos: scanner.position, snaps, roll, result }, [roll.data.buffer]);
  if (!result) setTimeout(run, 0);
}
