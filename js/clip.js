// "mp3書き出し": saves a stretch of the song, just as it sounds now (ON/OFF, quiet OFF, volumes), as an MP3 file.
// Times are seconds of continuous play, so a range may run on past the loop end; the page shows them wrapped into the loop.
(function () {
  'use strict';

  const { SPCEmu, SAMPLE_RATE } = window.SPC;
  const t = window.I18N.t;
  const $ = (id) => document.getElementById(id);
  const DEFAULT_SEC = 30, MIN_SEC = 1, MAX_SEC = 60;
  const PEAK = 0.9, MAX_BOOST = 4; // one sound alone is faint: the whole clip is raised towards this peak (balance kept)
  const EDGE_FADE = 0.01; // s: no click where the clip is cut

  const KBPS = 192;
  const VERSION = (document.querySelector('.version') || {}).textContent || '';

  // The MP3 encoder (lamejs, 156 KB) is loaded the first time something is saved
  let encoder = null;
  function loadEncoder() {
    if (!encoder) {
      encoder = new Promise((resolve, reject) => {
        const el = document.createElement('script');
        el.src = 'js/vendor/lame.min.js?v=' + VERSION;
        el.onload = () => resolve(window.lamejs);
        el.onerror = () => { encoder = null; el.remove(); reject(new Error('lame.min.js')); };
        document.head.appendChild(el);
      });
    }
    return encoder;
  }

  class ClipTool {
    // host: { song() -> { emu, buffer, title } | null, now(), duration(), loop(), wrap(sec), view(), sound() -> { text, all },
    //         audio() -> { ctx, out }, pause(), onOpen() }
    constructor(host) {
      this.host = host;
      this.open = false;
      this.start = 0; this.end = 0;
      this.settings = null; // sound settings of the emulator when the clip was cut (pattern shuffle must not change it)
      this.token = 0;       // the running render is dropped when this changes
      this.cache = null;    // { key, L, R }
      this.node = null;     // preview being played
      this.busy = false;
      $('clipOpen').addEventListener('click', () => this.cut());
      $('clipClose').addEventListener('click', () => this.close());
      $('clipPlay').addEventListener('click', () => (this.node ? this.stopPreview() : this.preview()));
      $('clipSave').addEventListener('click', () => this.save());
      for (const b of document.querySelectorAll('[data-clip]')) {
        b.addEventListener('click', () => { const [edge, d] = b.dataset.clip.split(','); this.move(edge, this[edge] + Number(d)); });
      }
      for (const edge of ['start', 'end']) this.dragging($(edge === 'start' ? 'clipL' : 'clipR'), edge);
      window.I18N.onChange(() => this.show());
    }

    // Select the last 30 s heard
    cut() {
      if (!this.host.song()) return;
      const now = this.host.now();
      this.stop();
      this.end = now >= MIN_SEC ? now : Math.min(DEFAULT_SEC, this.host.duration());
      this.start = Math.max(0, this.end - DEFAULT_SEC);
      this.open = true;
      this.capture();
      this.host.onOpen();
      this.show();
    }

    close() {
      this.stop();
      this.open = false;
      this.cache = null;
      this.show();
      this.draw();
    }

    // Take over the present ON/OFF and volumes (when cutting, and whenever the user changes them)
    capture() {
      const song = this.host.song();
      if (!this.open || !song) return;
      const d = song.emu.dsp;
      const key = [d.muteMask, [...d.gain], d.instGain ? [...d.instGain] : ''].join('|');
      if (this.settings && this.settings.key === key) { this.show(); return; }
      this.settings = { key, mute: d.muteMask, gain: [...d.gain], inst: d.instGain, sound: this.host.sound() };
      this.stop();
      this.show();
    }

    move(edge, sec) {
      if (edge === 'start') this.start = Math.max(0, this.end - MAX_SEC, Math.min(this.end - MIN_SEC, sec));
      else {
        const last = this.host.loop() ? Infinity : this.host.duration(); // a looping song goes on for ever
        this.end = Math.max(this.start + MIN_SEC, Math.min(this.start + MAX_SEC, last, sec));
      }
      this.stop();
      this.show();
    }

    dragging(el, edge) {
      let from = null;
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        from = { x: e.clientX, sec: this[edge] };
      });
      el.addEventListener('pointermove', (e) => {
        if (!from) return;
        const { t0, t1 } = this.host.view();
        this.move(edge, from.sec + ((e.clientX - from.x) / el.parentElement.clientWidth) * (t1 - t0));
      });
      const done = () => { from = null; };
      el.addEventListener('pointerup', done);
      el.addEventListener('pointercancel', done);
    }

    stop() {
      this.token++;
      this.busy = false;
      this.stopPreview();
    }

    stopPreview() {
      if (this.node) {
        const n = this.node;
        this.node = null;
        n.onended = null;
        try { n.stop(); } catch (e) { /* already ended */ }
      }
      this.show();
    }

    // Play the range on an emulator of its own; the song that is playing is not disturbed. Null when cancelled.
    async render() {
      const song = this.host.song(), s = this.settings;
      const a = Math.round(this.start * SAMPLE_RATE), n = Math.round((this.end - this.start) * SAMPLE_RATE);
      const swap = song.emu.dsp.swap;
      const c = this.cache;
      if (c && c.a === a && c.n === n && c.s === s && c.swap === swap) return c;
      const token = ++this.token;
      const emu = new SPCEmu(song.buffer);
      emu.snaps = song.emu.snaps.slice();
      emu.setSwaps(swap);
      emu.setGains(s.gain);
      emu.setMuteMask(s.mute);
      emu.setInstGains(s.inst);
      emu.prepareSeek(a);
      const from = emu.samplesPlayed, total = a + n - from;
      const L = new Float32Array(n), R = new Float32Array(n);
      this.busy = true;
      this.show();
      let done = 0;
      while (done < n) {
        const until = performance.now() + 20; // short slices: the audio output shares this thread
        while (done < n && performance.now() < until) {
          if (emu.samplesPlayed < a) { emu.seekStep(a, 1600); continue; }
          const k = Math.min(1600, n - done);
          emu.renderFloat(L, R, k, done);
          done += k;
        }
        $('clipStatus').textContent = t('音を作っています… {pct}%', { pct: Math.floor(((emu.samplesPlayed - from) / total) * 100) });
        await new Promise((r) => setTimeout(r, 0));
        if (token !== this.token) return null;
      }
      let peak = 0;
      for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
      const boost = peak > 0 ? Math.max(1, Math.min(MAX_BOOST, PEAK / peak)) : 1;
      for (let i = 0; i < n; i++) { L[i] *= boost; R[i] *= boost; }
      const f = Math.round(EDGE_FADE * SAMPLE_RATE);
      for (let i = 0; i < f; i++) {
        const g = i / f;
        L[i] *= g; R[i] *= g; L[n - 1 - i] *= g; R[n - 1 - i] *= g;
      }
      this.busy = false;
      this.cache = { a, n, s, swap, L, R };
      this.show();
      return this.cache;
    }

    async preview() {
      const { ctx, out } = this.host.audio(); // inside the click, so that the browser allows sound
      this.host.pause();
      const clip = await this.render();
      if (!clip) return;
      const buf = ctx.createBuffer(2, clip.n, SAMPLE_RATE);
      buf.copyToChannel(clip.L, 0);
      buf.copyToChannel(clip.R, 1);
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(out);
      node.onended = () => { if (this.node === node) { this.node = null; this.show(); } };
      this.playFrom = ctx.currentTime;
      this.ctx = ctx;
      node.start();
      this.node = node;
      this.show();
    }

    // Song position of the preview, or null
    previewSec() {
      return this.node ? Math.min(this.end, this.start + Math.max(0, this.ctx.currentTime - this.playFrom)) : null;
    }

    // Encode in short slices, so that the song playing meanwhile does not break up. Null when cancelled.
    async encode(clip) {
      const token = this.token, n = clip.n, BLOCK = 1152;
      this.busy = true;
      this.show();
      const lame = await loadEncoder();
      if (token !== this.token) return null;
      const enc = new lame.Mp3Encoder(2, SAMPLE_RATE, KBPS);
      const s16 = (x, from, to) => {
        const o = new Int16Array(to - from);
        for (let i = from; i < to; i++) o[i - from] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32768)));
        return o;
      };
      const out = [];
      let i = 0;
      while (i < n) {
        const until = performance.now() + 20;
        while (i < n && performance.now() < until) {
          const to = Math.min(n, i + BLOCK);
          out.push(enc.encodeBuffer(s16(clip.L, i, to), s16(clip.R, i, to)));
          i = to;
        }
        $('clipStatus').textContent = t('mp3 に変換しています… {pct}%', { pct: Math.floor((i / n) * 100) });
        await new Promise((r) => setTimeout(r, 0));
        if (token !== this.token) return null;
      }
      out.push(enc.flush());
      this.busy = false;
      this.show();
      return new Blob(out, { type: 'audio/mpeg' });
    }

    async save() {
      const name = this.fileName();
      const clip = await this.render();
      if (!clip) return;
      const token = this.token;
      let blob;
      try {
        blob = await this.encode(clip);
      } catch (e) {
        if (token !== this.token) return;
        this.busy = false;
        this.show();
        $('clipStatus').textContent = t('mp3 に変換できませんでした。通信を確かめて、もう一度押してください');
        return;
      }
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      $('clipStatus').textContent = t('保存しました：{name}', { name });
    }

    time(sec) {
      const s = Math.round(this.host.wrap(sec) * 10) / 10, m = Math.floor(s / 60);
      return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`;
    }

    fileName() {
      const at = (sec) => this.time(sec).replace(':', 'm').replace(/\.\d$/, 's');
      const { text, all } = this.settings.sound;
      return `${this.host.song().title} ${at(this.start)}-${at(this.end)}${all ? '' : ' ' + text}`
        .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 120) + '.mp3';
    }

    show() {
      $('clipBox').hidden = !this.open;
      $('clipOpen').classList.toggle('active', this.open);
      if (!this.open || !this.settings) return;
      const { text, all } = this.settings.sound;
      $('clipFrom').textContent = this.time(this.start);
      $('clipTo').textContent = this.time(this.end);
      $('clipLen').textContent = t('{sec} 秒', { sec: (this.end - this.start).toFixed(1) }) +
        (this.host.wrap(this.end) < this.host.wrap(this.start) ? t('（ループをまたぐ）') : '');
      $('clipPlay').textContent = this.node ? t('■ 止める') : t('▶ 試聴');
      $('clipPlay').disabled = $('clipSave').disabled = this.busy;
      if (this.busy) return;
      $('clipStatus').textContent = all
        ? t('いまは全部の音が ON です。聞かせたい音を S（ソロ）で選んでください')
        : t('聞かせる音：{sound}', { sound: text });
    }

    // Every animation frame: put the range on the piano roll (in two pieces when it runs over the loop end)
    draw() {
      const parts = [$('clipA'), $('clipB')], handles = [$('clipL'), $('clipR')];
      for (const el of [...parts, ...handles]) el.hidden = !this.open;
      if (!this.open) return;
      const { t0, t1 } = this.host.view(), loop = this.host.loop();
      const pct = (sec) => ((sec - t0) / (t1 - t0)) * 100;
      const a = this.host.wrap(this.start), b = this.host.wrap(this.end), len = this.end - this.start;
      let pieces;
      if (loop && len >= loop.len) pieces = [[Math.min(a, loop.start), loop.end]];
      else if (loop && b < a) pieces = [[a, loop.end], [loop.start, b]];
      else pieces = [[a, b]];
      parts.forEach((el, i) => {
        const p = pieces[i];
        const x0 = p ? Math.max(0, pct(p[0])) : 0, x1 = p ? Math.min(100, pct(p[1])) : 0;
        el.hidden = !(x1 > x0);
        el.style.left = x0 + '%';
        el.style.width = Math.max(0, x1 - x0) + '%';
      });
      [a, b].forEach((sec, i) => {
        const x = pct(sec);
        handles[i].hidden = x < -0.01 || x > 100.01;
        handles[i].style.left = x + '%';
      });
    }
  }

  window.ClipTool = ClipTool;
})();
