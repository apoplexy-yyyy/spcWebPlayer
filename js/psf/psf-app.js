// UI for the PSF player page
(function () {
  'use strict';

  const { PSFEmu, buildImage, SAMPLE_RATE } = window.PSF;
  const t = window.I18N.t;
  const $ = (id) => document.getElementById(id);
  const CH = 24;
  const QUIET_GAIN = 0.2;
  const COLORS = Array.from({ length: CH }, (_, i) => `hsl(${Math.round((i * 360) / CH)}, 75%, 62%)`);

  const state = {
    ctx: null, node: null, gain: null,
    emu: null, playing: false,
    enabled: new Array(CH).fill(true),
    quietOff: false,
    playlist: [],       // { name, buffer }
    libs: new Map(),    // lower-case name -> ArrayBuffer (every dropped file)
    index: -1,
    sync: null, lastPos: 0,
    seeking: false, seekToken: 0, seekDragging: false,
    loadToken: 0,
    rs: { pos: 0, ratio: 1, prevL: 0, prevR: 0, curL: 0, curR: 0, tl: new Float32Array(1), tr: new Float32Array(1) },
  };

  // ---------- channels ----------
  const channelEls = [];
  function buildChannels() {
    const box = $('channels');
    for (let i = 0; i < CH; i++) {
      const el = document.createElement('div');
      el.className = 'ch on';
      el.style.setProperty('--ch-color', COLORS[i]);
      el.innerHTML =
        `<button class="soloBtn" title="${t('ソロ')}">S</button>` +
        `<div class="num">${i + 1}</div>` +
        `<div class="meter"><i></i></div>` +
        `<button class="toggle">ON</button>`;
      el.querySelector('.toggle').addEventListener('click', () => toggleChannel(i));
      el.querySelector('.meter').addEventListener('click', () => toggleChannel(i));
      el.querySelector('.soloBtn').addEventListener('click', () => soloChannel(i));
      box.appendChild(el);
      channelEls.push({ el, bar: el.querySelector('.meter i'), btn: el.querySelector('.toggle'), shown: 0 });
    }
  }

  function applyMute() {
    let mask = 0;
    const gains = state.enabled.map((on, i) => {
      if (on) return 1;
      if (state.quietOff) return QUIET_GAIN;
      mask |= 1 << i;
      return 0;
    });
    if (state.emu) { state.emu.setGains(gains); state.emu.setMuteMask(mask); }
    const onCount = state.enabled.filter(Boolean).length;
    channelEls.forEach((c, i) => {
      const on = state.enabled[i];
      c.el.classList.toggle('on', on);
      c.el.classList.toggle('solo', on && onCount === 1);
      c.btn.textContent = on ? 'ON' : 'OFF';
    });
  }
  function toggleChannel(i) { state.enabled[i] = !state.enabled[i]; applyMute(); }
  function soloChannel(i) {
    const onlyThis = state.enabled.every((on, j) => on === (j === i));
    state.enabled = state.enabled.map((_, j) => onlyThis || j === i);
    applyMute();
  }
  function setAll(on) { state.enabled = state.enabled.map(() => on); applyMute(); }
  function setQuietOff(on) {
    state.quietOff = on;
    $('quietOff').classList.toggle('active', on);
    $('quietOff').setAttribute('aria-pressed', on ? 'true' : 'false');
    applyMute();
  }

  // ---------- audio ----------
  function ensureAudio() {
    if (state.ctx) return;
    let ctx;
    try { ctx = new AudioContext({ sampleRate: SAMPLE_RATE }); } catch (e) { ctx = new AudioContext(); }
    state.ctx = ctx;
    state.rs.ratio = SAMPLE_RATE / ctx.sampleRate;
    state.gain = ctx.createGain();
    state.gain.gain.value = $('volume').value / 100;
    const node = ctx.createScriptProcessor(4096, 0, 2);
    node.onaudioprocess = onAudio;
    node.connect(state.gain);
    state.gain.connect(ctx.destination);
    state.node = node;
  }

  function songInfo() { return state.emu ? state.emu.image.info : null; }
  // Length including fade, or 0 if the song has no length
  function songTotal() {
    const info = songInfo();
    if (!info || !info.lengthSec) return 0;
    return info.lengthSec + info.fadeSec;
  }

  function onAudio(ev) {
    const outL = ev.outputBuffer.getChannelData(0), outR = ev.outputBuffer.getChannelData(1);
    const n = outL.length;
    const emu = state.emu;
    if (!state.playing || !emu || state.seeking) { outL.fill(0); outR.fill(0); return; }
    const playTime = typeof ev.playbackTime === 'number' ? ev.playbackTime : state.ctx.currentTime + n / state.ctx.sampleRate;
    state.sync = { start: emu.samplesPlayed, time: playTime };
    if (state.rs.ratio === 1) emu.renderFloat(outL, outR, n);
    else {
      const rs = state.rs;
      for (let i = 0; i < n; i++) {
        while (rs.pos >= 1) {
          rs.prevL = rs.curL; rs.prevR = rs.curR;
          emu.renderFloat(rs.tl, rs.tr, 1);
          rs.curL = rs.tl[0]; rs.curR = rs.tr[0];
          rs.pos -= 1;
        }
        outL[i] = rs.prevL + (rs.curL - rs.prevL) * rs.pos;
        outR[i] = rs.prevR + (rs.curR - rs.prevR) * rs.pos;
        rs.pos += rs.ratio;
      }
    }
    // fade-out and end of song
    const info = songInfo();
    if ($('repeatMode').value !== 'endless' && info.lengthSec > 0) {
      const endPos = emu.samplesPlayed / SAMPLE_RATE;
      const startPos = endPos - n * state.rs.ratio / SAMPLE_RATE;
      const len = info.lengthSec, fade = info.fadeSec, total = len + fade;
      if (startPos >= total) {
        outL.fill(0); outR.fill(0);
        state.playing = false;
        setTimeout(onSongEnd, 0);
        return;
      }
      if (endPos > len) {
        for (let i = 0; i < n; i++) {
          const tt = startPos + (endPos - startPos) * (i / n);
          const g = tt <= len ? 1 : fade > 0 ? Math.max(0, 1 - (tt - len) / fade) : 0;
          outL[i] *= g; outR[i] *= g;
        }
      }
    }
  }

  function onSongEnd() {
    const mode = $('repeatMode').value;
    if (mode === 'restart') { restartTrack(true); return; }
    if (state.index + 1 < state.playlist.length) selectTrack(state.index + 1, true);
    else { stop(); }
  }

  function playPos() {
    const emu = state.emu;
    if (!emu) return 0;
    if (state.playing && state.sync && !state.seeking) {
      const ctx = state.ctx;
      const lat = ctx.outputLatency || ctx.baseLatency || 0;
      const p = state.sync.start + (ctx.currentTime - lat - state.sync.time) * SAMPLE_RATE;
      state.lastPos = Math.max(0, Math.min(p, emu.samplesPlayed));
    }
    return state.lastPos;
  }

  function play() {
    if (!state.emu) return;
    ensureAudio();
    state.ctx.resume();
    state.playing = true;
    updateTransport();
  }
  function pause() { state.playing = false; state.sync = null; updateTransport(); }
  function stop() {
    state.playing = false;
    if (state.emu) { state.emu.loadState(state.emu.snaps[0]); state.lastPos = 0; }
    state.sync = null;
    updateTransport();
  }
  function restartTrack(keepPlaying) {
    if (!state.emu) return;
    state.emu.loadState(state.emu.snaps[0]);
    state.lastPos = 0; state.sync = null;
    state.playing = keepPlaying;
    updateTransport();
  }

  function updateTransport() {
    const has = !!state.emu;
    $('play').disabled = !has; $('stop').disabled = !has;
    $('prev').disabled = state.index <= 0;
    $('next').disabled = state.index < 0 || state.index >= state.playlist.length - 1;
    $('seek').disabled = !has;
    $('play').textContent = state.playing ? '⏸' : '▶';
  }

  // ---------- files ----------
  function isSong(name) { return /\.(psf|minipsf|psf1)$/i.test(name); }

  async function addFiles(fileList) {
    const files = [...fileList];
    const read = await Promise.all(files.map(async (f) => ({ name: f.name, buffer: await f.arrayBuffer() })));
    for (const f of read) state.libs.set(f.name.toLowerCase(), f.buffer);
    const songs = read.filter((f) => isSong(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!songs.length) {
      if (read.length) showError(t('PSF ファイル（.psf / .minipsf）が見つかりません。.psflib だけでは再生できません'));
      return;
    }
    const start = state.playlist.length;
    state.playlist.push(...songs);
    renderPlaylist();
    if (state.index < 0 || !state.playing) selectTrack(start, false);
  }

  function renderPlaylist() {
    const box = $('playlistBox'), ol = $('playlist');
    box.hidden = state.playlist.length < 2;
    ol.innerHTML = '';
    state.playlist.forEach((item, i) => {
      const li = document.createElement('li');
      li.textContent = item.title || item.name;
      if (i === state.index) li.className = 'current';
      li.addEventListener('click', () => selectTrack(i, true));
      ol.appendChild(li);
    });
  }

  async function selectTrack(i, autoplay) {
    if (i < 0 || i >= state.playlist.length) return;
    const token = ++state.loadToken;
    const item = state.playlist[i];
    state.playing = false;
    state.index = i;
    hideError();
    let image;
    try {
      image = await buildImage(item.buffer, async (name) => state.libs.get(String(name).toLowerCase()) || null);
    } catch (e) {
      if (token !== state.loadToken) return;
      state.emu = null;
      showError(e.message);
      $('title').textContent = item.name;
      $('meta').textContent = '';
      updateTransport();
      renderPlaylist();
      return;
    }
    if (token !== state.loadToken) return;
    state.emu = new PSFEmu(image);
    state.lastPos = 0; state.sync = null; state.rs.pos = 0;
    channelEls.forEach((c) => { c.shown = 0; });
    applyMute();
    const info = image.info;
    item.title = info.title || item.name;
    $('title').textContent = item.title;
    $('meta').textContent = [info.game, info.artist, info.year, info.psfby && ('PSF: ' + info.psfby)].filter(Boolean).join(' ／ ');
    const total = songTotal();
    $('length').textContent = total ? fmt(total) : '--:--';
    $('seek').max = String(total || 600);
    renderPlaylist();
    updateTransport();
    if (autoplay) play();
  }

  // ---------- seeking ----------
  async function seekTo(sec) {
    const emu = state.emu;
    if (!emu) return;
    const token = ++state.seekToken;
    const target = Math.max(0, Math.floor(sec * SAMPLE_RATE));
    const wasPlaying = state.playing;
    state.seeking = true;
    emu.prepareSeek(target);
    const from = emu.samplesPlayed;
    const status = $('seekStatus');
    while (true) {
      const t0 = performance.now();
      let done = false;
      while (!done && performance.now() - t0 < 30) done = emu.seekStep(target, 2000);
      if (done) break;
      const pct = Math.round(((emu.samplesPlayed - from) / Math.max(1, target - from)) * 100);
      status.textContent = t('シーク中… {pct}%（{a} / {b}）', { pct, a: fmt(emu.samplesPlayed / SAMPLE_RATE), b: fmt(sec) });
      await new Promise((r) => setTimeout(r, 0));
      if (token !== state.seekToken) return;
    }
    if (token !== state.seekToken) return;
    status.textContent = '';
    state.lastPos = emu.samplesPlayed;
    state.sync = null;
    state.seeking = false;
    state.playing = wasPlaying;
    updateTransport();
  }

  // ---------- UI loop ----------
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }

  function frame() {
    const emu = state.emu;
    if (emu) {
      const pos = state.seeking ? parseFloat($('seek').value) : playPos() / SAMPLE_RATE;
      if (!state.seekDragging) {
        $('elapsed').textContent = fmt(pos);
        $('seek').value = String(pos);
      }
      const snaps = emu.snaps.length;
      const total = parseFloat($('seek').max) || 1;
      $('seekCached').style.width = Math.min(100, ((snaps - 1) * 10 / total) * 100) + '%';
      const voices = emu.spu.v;
      for (let i = 0; i < CH; i++) {
        const c = channelEls[i];
        const lv = Math.min(1, voices[i].level / 12000);
        voices[i].level = 0;
        c.shown = Math.max(lv, c.shown * 0.85);
        c.bar.style.height = (c.shown * 100).toFixed(1) + '%';
      }
    }
    requestAnimationFrame(frame);
  }

  function showError(msg) { const e = $('error'); e.textContent = msg; e.hidden = false; }
  function hideError() { $('error').hidden = true; }

  function init() {
    buildChannels();
    applyMute();
    updateTransport();
    $('file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    const drop = $('drop');
    ['dragenter', 'dragover'].forEach((ty) => document.addEventListener(ty, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ty) => document.addEventListener(ty, (e) => {
      e.preventDefault();
      if (ty === 'drop' || e.target === document.documentElement) drop.classList.remove('over');
    }));
    document.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

    $('play').addEventListener('click', () => (state.playing ? pause() : play()));
    $('stop').addEventListener('click', stop);
    $('prev').addEventListener('click', () => selectTrack(state.index - 1, state.playing));
    $('next').addEventListener('click', () => selectTrack(state.index + 1, state.playing));
    $('allOn').addEventListener('click', () => setAll(true));
    $('allOff').addEventListener('click', () => setAll(false));
    $('quietOff').addEventListener('click', () => setQuietOff(!state.quietOff));
    $('volume').addEventListener('input', (e) => { if (state.gain) state.gain.gain.value = e.target.value / 100; });
    const seek = $('seek');
    seek.addEventListener('input', () => { state.seekDragging = true; $('elapsed').textContent = fmt(parseFloat(seek.value)); });
    seek.addEventListener('change', () => { state.seekDragging = false; seekTo(parseFloat(seek.value)); });

    document.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'SELECT' || (e.target.tagName === 'INPUT' && e.target.type !== 'range')) return;
      if (e.code === 'Space' && state.emu) { state.playing ? pause() : play(); e.preventDefault(); }
      else if ((e.code === 'ArrowLeft' || e.code === 'ArrowRight') && state.emu && e.target !== seek) {
        const d = e.code === 'ArrowLeft' ? -5 : 5;
        seekTo(Math.max(0, playPos() / SAMPLE_RATE + d));
        e.preventDefault();
      }
    });

    const feedback = () => { $('feedbackLink').href = 'https://docs.google.com/forms/d/e/1FAIpQLSc7MyyJaD1YJLHzS2oYbVgQaono_sFIBUAHIID68HomW41pHQ/viewform?usp=pp_url&entry.1060293604=' + encodeURIComponent(location.href); };
    feedback();
    window.I18N.onChange(() => {
      feedback();
      channelEls.forEach((c) => { c.el.querySelector('.soloBtn').title = t('ソロ'); });
      if (state.index < 0) $('title').textContent = t('ファイル未選択');
      $('toSpc').href = 'index.html' + (window.I18N.lang === 'en' ? '?lang=en' : '');
    });
    $('toSpc').href = 'index.html' + (window.I18N.lang === 'en' ? '?lang=en' : '');
    requestAnimationFrame(frame);
  }

  init();
})();
