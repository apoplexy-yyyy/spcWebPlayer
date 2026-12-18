// Stem Player: plays audio files and splits them into stems with an AI model running in the browser
// (js/mp3/sep-worker.js). Each stem can be switched ON/OFF, soloed and given its own volume.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const t = (k, p) => I18N.t(k, p);
  const SR = 44100;
  const QUIET_GAIN = 0.1;
  const MAX_CACHE = 4; // separated songs kept in memory
  const VQ = new URL(document.currentScript.src).search; // ?v=... for the worker
  const CPU_ONLY = new URLSearchParams(location.search).has('cpu'); // ?cpu: never use WebGPU (for testing)

  const STEM_INFO = {
    mix: { label: '原曲', color: '#cfd3dc' },
    vocals: { label: 'ボーカル', color: '#ff6bcb' },
    drums: { label: 'ドラム', color: '#ffa94d' },
    bass: { label: 'ベース', color: '#5d8bff' },
    guitar: { label: 'ギター', color: '#ffe14d' },
    piano: { label: 'ピアノ', color: '#4dd8e8' },
    other: { label: 'その他', color: '#6ee26e' },
    instrumental: { label: '伴奏', color: '#b26bff' },
  };
  const MODELS = window.SEP_MODELS;

  const state = {
    playlist: [],      // { id, name, buffer, title, artist, audio }
    index: -1,
    tracks: [],        // { key, buffer: AudioBuffer }
    separated: false,
    prefs: {},         // key -> { on, vol } (kept across songs)
    quietOff: false,
    playing: false,
    startAt: 0,
    pausedAt: 0,
    seekDrag: false,
  };
  let nextId = 1;

  // ---------- audio graph ----------
  let ctx = null, master = null;
  let nodes = []; // per track { gain, analyser, src, data }

  function ensureCtx() {
    if (ctx) return;
    try { ctx = new AudioContext({ sampleRate: SR }); } catch (e) { ctx = new AudioContext(); }
    master = ctx.createGain();
    master.gain.value = $('volume').value / 100;
    master.connect(ctx.destination);
    buildNodes();
  }

  function buildNodes() {
    nodes.forEach((n) => { stopSrc(n); n.gain.disconnect(); n.analyser.disconnect(); });
    nodes = [];
    if (!ctx) return;
    nodes = state.tracks.map(() => {
      const gain = ctx.createGain(), analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      gain.connect(analyser);
      analyser.connect(master);
      return { gain, analyser, src: null, data: new Float32Array(analyser.fftSize) };
    });
    applyGains(true);
  }

  function stopSrc(n) {
    if (!n.src) return;
    n.src.onended = null;
    try { n.src.stop(); } catch (e) { /* not started */ }
    n.src.disconnect();
    n.src = null;
  }

  function duration() {
    const it = current();
    return it && it.audio ? it.audio.duration : 0;
  }

  function position() {
    if (state.playing && ctx) return Math.max(0, Math.min(duration(), ctx.currentTime - state.startAt));
    return state.pausedAt;
  }

  function startSources(offset) {
    ensureCtx();
    ctx.resume();
    nodes.forEach(stopSrc);
    const when = ctx.currentTime + 0.03;
    state.startAt = when - offset;
    state.tracks.forEach((tr, i) => {
      const src = ctx.createBufferSource();
      src.buffer = tr.buffer;
      src.connect(nodes[i].gain);
      src.start(when, Math.max(0, Math.min(offset, tr.buffer.duration)));
      nodes[i].src = src;
    });
  }

  function trackGain(i) {
    const p = pref(state.tracks[i].key);
    const g = p.vol / 100;
    if (p.on) return g;
    return state.quietOff ? g * QUIET_GAIN : 0;
  }

  function applyGains(now) {
    if (!ctx) return;
    nodes.forEach((n, i) => {
      const g = trackGain(i);
      if (now) n.gain.gain.value = g;
      else n.gain.gain.setTargetAtTime(g, ctx.currentTime, 0.015);
    });
  }

  function pref(key) {
    if (!state.prefs[key]) state.prefs[key] = { on: true, vol: 100 };
    return state.prefs[key];
  }

  // ---------- transport ----------
  function current() { return state.playlist[state.index] || null; }

  function play() {
    const it = current();
    if (!it || !it.audio) return;
    if (position() >= duration() - 0.05) state.pausedAt = 0;
    startSources(state.pausedAt);
    state.playing = true;
    maybeSeparate(it);
    updateTransport();
  }

  function pause() {
    state.pausedAt = position();
    state.playing = false;
    nodes.forEach(stopSrc);
    updateTransport();
  }

  function stop() {
    state.playing = false;
    nodes.forEach(stopSrc);
    state.pausedAt = 0;
    updateTransport();
  }

  function seekTo(sec) {
    sec = Math.max(0, Math.min(duration(), sec));
    if (state.playing) startSources(sec);
    else state.pausedAt = sec;
  }

  function onSongEnd() {
    const mode = $('repeatMode').value;
    const n = state.playlist.length;
    if (cycleReady()) {
      // part cycling: play the song again with the next pattern; once every pattern has had its turn, go on as set
      if (!cycleFinished()) { applyPattern(nextPattern()); seekTo(0); if (!state.playing) play(); return; }
      resetCycle();
    }
    if (mode === 'one' || (mode === 'all' && n === 1)) { seekTo(0); if (!state.playing) play(); return; }
    if (state.index < n - 1 || mode === 'all') { selectTrack((state.index + 1) % n, true); return; }
    stop();
  }

  // ---------- part cycling (like the channel shuffle of the SPC / PSF pages) ----------
  // The first time through plays every part; each time the song ends it plays again with the next ON/OFF pattern.
  const cycle = { key: '', list: [], idx: -1, bag: [], current: 0 };
  const popcount = (m) => { let c = 0; while (m) { c += m & 1; m >>>= 1; } return c; };

  function cycleActive() { return $('cycleMode').value !== 'off'; }
  function cycleReady() { return cycleActive() && state.separated && state.tracks.length > 1; }

  function buildPatterns() {
    const n = state.tracks.length, type = $('cyclePattern').value;
    const key = state.tracks.map((tr) => tr.key).join(',') + ':' + type;
    if (key === cycle.key) return;
    cycle.key = key;
    cycle.idx = -1;
    cycle.bag = [];
    const list = [];
    if (type === 'solo') for (let v = 0; v < n; v++) list.push(1 << v);
    else {
      for (let m = 1; m < (1 << n); m++) list.push(m);
      list.sort((a, b) => popcount(a) - popcount(b) || a - b);
    }
    cycle.list = list;
  }

  function nextPattern() {
    buildPatterns();
    const list = cycle.list;
    if ($('cycleMode').value === 'random') {
      if (!cycle.bag.length) {
        const bag = list.slice();
        for (let i = bag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [bag[i], bag[j]] = [bag[j], bag[i]];
        }
        if (bag.length > 1 && bag[bag.length - 1] === cycle.current) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
        cycle.bag = bag;
      }
      const m = cycle.bag.pop();
      cycle.idx = list.indexOf(m);
      return m;
    }
    cycle.idx = (cycle.idx + 1) % list.length;
    return list[cycle.idx];
  }

  function applyPattern(mask) {
    cycle.current = mask;
    state.tracks.forEach((tr, v) => { pref(tr.key).on = !!(mask & (1 << v)); });
    applyGains();
    updateCards();
    updateCycleStatus();
  }

  function cycleFinished() {
    if (!cycle.current || !cycle.list.length) return false;
    return $('cycleMode').value === 'random' ? !cycle.bag.length : cycle.idx >= cycle.list.length - 1;
  }

  // New song, new parts or cycling turned off: start over with every part ON
  function resetCycle() {
    const was = cycle.current;
    cycle.key = '';
    cycle.current = 0;
    cycle.idx = -1;
    cycle.bag = [];
    if (was) {
      for (const k in state.prefs) state.prefs[k].on = true;
      applyGains();
      updateCards();
    }
    updateCycleStatus();
  }

  function onCycleSettingsChanged() {
    localStorage.setItem('stemCycle', $('cycleMode').value);
    localStorage.setItem('stemCyclePattern', $('cyclePattern').value);
    if (!cycleActive()) { resetCycle(); return; }
    cycle.key = '';
    // switched on (or the pattern type changed) while a separated song plays: start right away
    if (cycleReady() && state.playing) applyPattern(nextPattern());
    updateCycleStatus();
  }

  function updateCycleStatus() {
    const el = $('cycleStatus');
    if (!el) return;
    if (!cycleActive()) { el.textContent = ''; return; }
    if (!cycle.current) { el.textContent = t('1 回目は全パート、曲が終わるたびに切り替えます'); return; }
    const names = state.tracks.filter((tr, v) => cycle.current & (1 << v)).map((tr) => t((STEM_INFO[tr.key] || { label: tr.key }).label)).join('+');
    const progress = $('cycleMode').value === 'random' ? t('ランダム・一巡まであと {n}', { n: cycle.bag.length }) : `${cycle.idx + 1}/${cycle.list.length}`;
    el.textContent = `${names}（${progress}）`;
  }

  function updateTransport() {
    const has = !!(current() && current().audio);
    $('play').disabled = !has;
    $('stop').disabled = !has;
    $('seek').disabled = !has;
    $('prev').disabled = !(state.index > 0);
    $('next').disabled = !(state.index >= 0 && state.index < state.playlist.length - 1);
    $('play').textContent = state.playing ? '⏸' : '▶';
    $('length').textContent = has ? fmt(duration()) : '--:--';
    $('seek').max = has ? duration() : 1;
  }

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };

  // ---------- tracks and cards ----------
  let cardEls = [];

  function setTracks(tracks, separated) {
    const pos = position();
    const wasPlaying = state.playing;
    if (ctx) nodes.forEach(stopSrc);
    state.tracks = tracks;
    state.separated = separated;
    buildNodes();
    buildCards();
    waveDirty = true;
    if (wasPlaying) startSources(pos);
  }

  function powerSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>';
  }

  function buildCards() {
    const box = $('stems');
    box.innerHTML = '';
    cardEls = state.tracks.map((tr, i) => {
      const info = STEM_INFO[tr.key] || { label: tr.key, color: '#ccc' };
      const p = pref(tr.key);
      const el = document.createElement('div');
      el.className = 'ch stem';
      el.style.setProperty('--ch-color', info.color);
      el.innerHTML =
        `<div class="num">${t(info.label)}</div>` +
        `<div class="mv"><div class="meter"><i></i></div>` +
        `<input class="chVol" type="range" min="0" max="400" step="5" value="${p.vol}" title="${t('音量（ダブルクリックで 100% に戻す）')}"></div>` +
        `<div class="chVolVal">${p.vol}%</div>` +
        `<div class="btns"><button class="toggle" title="ON/OFF (${i + 1})">${powerSvg()}</button><button class="soloBtn" title="${t('ソロ')} (Shift+${i + 1})">S</button></div>` +
        `<button class="dl" type="button" title="${t('WAV で保存')}">⤓</button>`;
      el.querySelector('.toggle').addEventListener('click', () => toggleTrack(i));
      el.querySelector('.soloBtn').addEventListener('click', () => soloTrack(i));
      el.querySelector('.dl').addEventListener('click', () => downloadTrack(i));
      const vol = el.querySelector('.chVol'), volVal = el.querySelector('.chVolVal');
      const setVol = (v) => { p.vol = v; vol.value = v; volVal.textContent = v + '%'; applyGains(); };
      vol.addEventListener('input', () => setVol(Number(vol.value)));
      vol.addEventListener('dblclick', () => setVol(100));
      vol.addEventListener('keydown', (e) => { if (e.key.startsWith('Arrow')) e.stopPropagation(); });
      box.appendChild(el);
      return { el, bar: el.querySelector('.meter i'), shown: 0 };
    });
    box.style.setProperty('--n', Math.max(1, state.tracks.length));
    updateCards();
  }

  function updateCards() {
    const onCount = state.tracks.filter((tr) => pref(tr.key).on).length;
    cardEls.forEach((c, i) => {
      const on = pref(state.tracks[i].key).on;
      c.el.classList.toggle('on', on);
      c.el.classList.toggle('solo', on && onCount === 1 && state.tracks.length > 1);
    });
    waveDirty = true;
  }

  function toggleTrack(i) {
    if (!state.tracks[i]) return;
    const p = pref(state.tracks[i].key);
    p.on = !p.on;
    applyGains();
    updateCards();
  }

  function soloTrack(i) {
    if (!state.tracks[i]) return;
    const onlyThis = state.tracks.every((tr, j) => pref(tr.key).on === (j === i));
    state.tracks.forEach((tr, j) => { pref(tr.key).on = onlyThis || j === i; });
    applyGains();
    updateCards();
  }

  function setAll(on) {
    state.tracks.forEach((tr) => { pref(tr.key).on = on; });
    applyGains();
    updateCards();
  }

  function setQuietOff(on) {
    state.quietOff = on;
    const b = $('quietOff');
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    applyGains();
  }

  // ---------- WAV export ----------
  function downloadTrack(i) {
    const tr = state.tracks[i], it = current();
    if (!tr || !it) return;
    const b = tr.buffer, n = b.length, chs = Math.min(2, b.numberOfChannels);
    const data = [];
    for (let c = 0; c < chs; c++) data.push(b.getChannelData(c));
    const bytes = 44 + n * chs * 2;
    const buf = new ArrayBuffer(bytes), v = new DataView(buf);
    const str = (o, s) => { for (let k = 0; k < s.length; k++) v.setUint8(o + k, s.charCodeAt(k)); };
    str(0, 'RIFF'); v.setUint32(4, bytes - 8, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, chs, true);
    v.setUint32(24, b.sampleRate, true); v.setUint32(28, b.sampleRate * chs * 2, true); v.setUint16(32, chs * 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * chs * 2, true);
    let o = 44;
    for (let k = 0; k < n; k++) {
      for (let c = 0; c < chs; c++) {
        const s = Math.max(-1, Math.min(1, data[c][k]));
        v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        o += 2;
      }
    }
    const base = it.name.replace(/\.[^.]+$/, '');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    a.download = `${base} - ${tr.key}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // ---------- separation ----------
  let worker = null;
  let jobSeq = 0;
  let job = null;            // running job { id, item, modelId, background }
  const cache = new Map();   // `${itemId}|${modelId}` -> { stems: [{ key, buffer }], backend, sec }
  let lastStatus = null;

  function modelId() { return $('model').value; }
  const cacheKey = (item, mid) => `${item.id}|${mid}`;

  // Does the page itself get a GPU? (tells "the browser gives no GPU" apart from "only the worker gets none")
  let pageAdapter = null;
  if (navigator.gpu && !CPU_ONLY) {
    navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
      .then((a) => a || navigator.gpu.requestAdapter())
      .then((a) => { pageAdapter = !!a; }, () => { pageAdapter = false; });
  }

  function getWorker() {
    if (!worker) {
      worker = new Worker('js/mp3/sep-worker.js' + VQ, { type: 'module' });
      worker.onmessage = onWorkerMessage;
      worker.onerror = (e) => {
        if (job) { const j = job; job = null; failJob(j, e.message || 'worker error'); }
      };
    }
    return worker;
  }

  // ---- separation results kept in this browser (IndexedDB 'mp3stems'), so a song is not separated twice ----
  // A record: { name: `${file}|${bytes}|${model}`, stems: [{ key, left: Int16Array, right: Int16Array }], length, backend, gpuNote, sec }
  const STEM_STORE = 'mp3stems';
  const savedKey = (item, mid) => `${item.name}|${item.buffer.byteLength}|${mid}`;

  function toInt16(f) {
    const out = new Int16Array(f.length);
    for (let i = 0; i < f.length; i++) { const v = f[i] < -1 ? -1 : f[i] > 1 ? 1 : f[i]; out[i] = v < 0 ? v * 32768 : v * 32767; }
    return out;
  }
  function fromInt16(a) {
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] < 0 ? a[i] / 32768 : a[i] / 32767;
    return out;
  }

  function saveStems(item, mid, val) {
    const rec = {
      name: savedKey(item, mid), length: val.stems[0] ? val.stems[0].buffer.length : 0,
      backend: val.backend, gpuNote: val.gpuNote, sec: val.sec, added: Date.now(),
      stems: val.stems.map((s) => ({ key: s.key, left: toInt16(s.buffer.getChannelData(0)), right: toInt16(s.buffer.getChannelData(1)) })),
    };
    FileStore.putRecord(STEM_STORE, rec);
  }

  // Looks for a saved result of `item` with model `mid`; puts it in the cache. Resolves true if found.
  function loadSavedStems(item, mid) {
    if (!item.noSaved) item.noSaved = new Set();
    if (item.noSaved.has(mid)) return Promise.resolve(false);
    if (!item.loadingSaved) item.loadingSaved = {};
    if (!item.loadingSaved[mid]) {
      item.loadingSaved[mid] = FileStore.get(STEM_STORE, savedKey(item, mid)).then((rec) => {
        delete item.loadingSaved[mid];
        if (!rec || !rec.stems || !rec.stems.length) { item.noSaved.add(mid); return false; }
        const stems = rec.stems.map((s) => {
          const buffer = new AudioBuffer({ numberOfChannels: 2, length: s.left.length, sampleRate: SR });
          buffer.copyToChannel(fromInt16(s.left), 0);
          buffer.copyToChannel(fromInt16(s.right), 1);
          return { key: s.key, buffer };
        });
        putCache(cacheKey(item, mid), { stems, backend: rec.backend, gpuNote: rec.gpuNote, sec: rec.sec, saved: true });
        return true;
      }, () => { delete item.loadingSaved[mid]; return false; });
    }
    return item.loadingSaved[mid];
  }

  // Start separating `item` with the chosen model unless it is cached, saved or already running
  function maybeSeparate(item, background, force) {
    if (!item || !item.audio) return;
    const mid = modelId();
    if (cache.has(cacheKey(item, mid))) return;
    if (!(item.noSaved && item.noSaved.has(mid))) {
      // look in the browser first; separate only if nothing is saved
      loadSavedStems(item, mid).then((found) => {
        if (found) { savedArrived(item, mid); return; }
        maybeSeparate(item, background, force);
      });
      return;
    }
    if (!force && item.sepSkip === mid) return; // the user stopped it
    if (job && job.item === item && job.modelId === mid) { if (!background) job.background = false; updateSepUI(); return; }
    if (job) {
      if (background) return; // the song being played keeps the worker
      // a job that is downloading the model or is half done finishes first; this song starts right after (kick)
      if (worthFinishing()) { job.background = true; updateSepUI(); return; }
      cancelJob();
    }
    item.sepError = null;
    item.sepSkip = null;
    const a = item.audio;
    const left = new Float32Array(a.getChannelData(0));
    const right = a.numberOfChannels > 1 ? new Float32Array(a.getChannelData(1)) : new Float32Array(left);
    job = { id: ++jobSeq, item, modelId: mid, background: !!background };
    lastStatus = null;
    getWorker().postMessage({ type: 'separate', job: job.id, modelId: mid, left, right, cpuOnly: CPU_ONLY, pageGpu: !!navigator.gpu, pageAdapter }, [left.buffer, right.buffer]);
    updateSepUI();
  }

  function worthFinishing() {
    const s = lastStatus;
    if (!s || job.modelId !== modelId()) return false;
    if (s.phase === 'download' || s.phase === 'init') return true;
    return s.phase === 'run' && s.count > 0 && s.done / s.count >= 0.5;
  }

  // A saved result came in: play it if it is for the song and model on screen, then let the worker go on
  function savedArrived(item, mid) {
    if (item === current() && mid === modelId()) showCurrentTracks();
    updateSepUI();
    if (!job) kick();
  }

  function cancelJob() {
    if (!job) return;
    getWorker().postMessage({ type: 'cancel', job: job.id });
    job = null;
  }

  // The worker is free (or busy with another song): separate the song being played, else prepare the next one
  function kick() {
    const it = current();
    if (it && it.audio && !cache.has(cacheKey(it, modelId())) && it.sepSkip !== modelId() &&
        !(it.sepError && it.sepError.modelId === modelId())) {
      if (!job || job.item !== it) maybeSeparate(it);
      return;
    }
    prefetchNext();
  }

  function onWorkerMessage(e) {
    const m = e.data;
    if (!job || m.job !== job.id) return;
    if (m.type === 'status') {
      lastStatus = m;
      // a song left behind that has not got far: give the worker to the song being played
      if (job.background && job.item !== current() && m.phase === 'run' && m.count && m.done / m.count < 0.5) {
        const it = current();
        if (it && it.audio && !cache.has(cacheKey(it, modelId())) && it.sepSkip !== modelId()) { cancelJob(); kick(); return; }
      }
      updateSepUI();
    } else if (m.type === 'result') {
      const j = job;
      job = null;
      const model = MODELS.find((x) => x.id === m.modelId);
      const stems = model.stems.filter((k) => m.stems[k]).map((k) => {
        const s = m.stems[k];
        const buffer = new AudioBuffer({ numberOfChannels: 2, length: s.left.length, sampleRate: SR });
        buffer.copyToChannel(s.left, 0);
        buffer.copyToChannel(s.right, 1);
        return { key: k, buffer };
      });
      const val = { stems, backend: m.backend, gpuNote: m.gpuNote, sec: m.sec };
      putCache(cacheKey(j.item, m.modelId), val);
      saveStems(j.item, m.modelId, val);
      if (j.item === current() && m.modelId === modelId()) setTracks(stems, true);
      updateSepUI();
      kick();
    } else if (m.type === 'error') {
      const j = job;
      job = null;
      failJob(j, m.message);
      if (j.item !== current()) kick();
    } else if (m.type === 'cancelled') {
      job = null;
      updateSepUI();
    }
  }

  function failJob(j, message) {
    j.item.sepError = { modelId: j.modelId, message };
    updateSepUI();
  }

  function putCache(key, val) {
    cache.delete(key);
    cache.set(key, val);
    const keep = new Set(state.playlist.slice(Math.max(0, state.index), state.index + 2).map((it) => it.id));
    for (const k of cache.keys()) {
      if (cache.size <= MAX_CACHE) break;
      if (!keep.has(Number(k.split('|')[0]))) cache.delete(k);
    }
  }

  // After the current song is done, prepare the next one in the background
  function prefetchNext() {
    if (job || state.playlist.length < 2) return;
    const it = current();
    if (!it || !cache.has(cacheKey(it, modelId()))) return;
    const nextIdx = (state.index + 1) % state.playlist.length;
    if ($('repeatMode').value === 'none' && nextIdx === 0) return;
    const nx = state.playlist[nextIdx];
    decodeItem(nx).then(() => { if (!job && nx.audio) maybeSeparate(nx, true); }).catch(() => {});
  }

  function updateSepUI() {
    const it = current();
    const box = $('sepBox');
    if (!it || !it.audio) { box.hidden = true; return; }
    box.hidden = false;
    const mid = modelId();
    const hit = cache.get(cacheKey(it, mid));
    const fill = $('sepFill');
    let text = '', pct = 0, cancel = false, retry = false;
    if (hit) {
      pct = 100;
      text = hit.saved ? t('分離済み（ブラウザに保存した結果）')
        : t('分離済み（{backend}、{sec} 秒）', { backend: backendName(hit.backend, hit.gpuNote), sec: Math.round(hit.sec) });
    } else if (job && job.item === it && job.modelId === mid) {
      cancel = true;
      const s = lastStatus;
      if (!s) text = t('準備中…');
      else if (s.phase === 'download') {
        pct = (s.loaded / s.total) * 100;
        text = t('モデルをダウンロード中 {a} / {b} MB', { a: (s.loaded / 1e6).toFixed(0), b: (s.total / 1e6).toFixed(0) });
      } else if (s.phase === 'init') text = t('モデルを準備中…');
      else {
        pct = s.count ? (s.done / s.count) * 100 : 0;
        text = t('分離中 {pct}%（{backend}）', { pct: Math.floor(pct), backend: backendName(s.backend, s.gpuNote) });
      }
    } else if (it.sepError && it.sepError.modelId === mid) {
      text = t('分離できませんでした：{msg}', { msg: it.sepError.message });
      retry = true;
    } else {
      const waiting = job && it.sepSkip !== mid;
      if (waiting) {
        const s = lastStatus;
        const pct = s && s.phase === 'run' && s.count ? Math.floor((s.done / s.count) * 100) : 0;
        text = s && s.phase === 'download' ? t('モデルをダウンロード中 {a} / {b} MB', { a: (s.loaded / 1e6).toFixed(0), b: (s.total / 1e6).toFixed(0) })
          : t('ほかの曲の分離（{pct}%）が終わったら、この曲を分離します', { pct });
      } else {
        text = t('まだ分離していません（原曲を再生します）');
        retry = true;
      }
    }
    fill.style.width = pct + '%';
    box.classList.toggle('done', !!hit);
    $('sepStatus').textContent = text;
    $('sepCancel').hidden = !cancel;
    $('sepRetry').hidden = !retry;
  }

  // "CPU" comes with the reason WebGPU is not used
  function backendName(b, note) {
    if (b === 'webgpu') return 'WebGPU';
    if (!note) return 'CPU';
    let why;
    if (note === 'no-webgpu') why = t('このブラウザは WebGPU に未対応');
    else if (note === 'no-webgpu-worker') why = t('このブラウザは裏の計算（Worker）で WebGPU を使えません');
    else if (note === 'no-adapter') why = t('WebGPU で使える GPU が見つかりません');
    else if (note === 'no-adapter-worker') why = t('裏の計算（Worker）にだけ GPU が渡されません。ブラウザを完全に再起動してみてください');
    else if (note === 'cpu-param') why = '?cpu';
    else why = t('WebGPU でエラー：{msg}', { msg: note.replace(/^error: /, '').slice(0, 120) });
    return `CPU・${why}`;
  }

  // Tracks for the current song: separated stems if we have them, else the original
  function showCurrentTracks() {
    const it = current();
    if (!it || !it.audio) { setTracks([], false); return; }
    const hit = cache.get(cacheKey(it, modelId()));
    if (hit) setTracks(hit.stems, true);
    else if (!(state.tracks.length === 1 && state.tracks[0].buffer === it.audio)) setTracks([{ key: 'mix', buffer: it.audio }], false);
  }

  // ---------- files ----------
  function decodeItem(item) {
    if (item.audio) return Promise.resolve(item.audio);
    if (!item.decoding) {
      const off = new OfflineAudioContext(2, 1, SR);
      item.decoding = off.decodeAudioData(item.buffer.slice(0)).then((audio) => {
        item.audio = audio;
        item.decoding = null;
        return audio;
      }, (e) => { item.decoding = null; throw e; });
    }
    return item.decoding;
  }

  // Free decoded audio of songs far from the current one
  function trimMemory() {
    const keep = new Set([state.index, (state.index + 1) % state.playlist.length]);
    state.playlist.forEach((it, i) => { if (!keep.has(i)) it.audio = null; });
    for (const k of [...cache.keys()]) {
      const id = Number(k.split('|')[0]);
      if (!state.playlist.some((it, i) => keep.has(i) && it.id === id)) cache.delete(k);
    }
  }

  // Until a file is loaded every control of the player is off (choosing files stays on, and so does the model, which is picked before the first separation)
  function setControlsEnabled(on) {
    for (const el of document.querySelectorAll('.player button, .player input, .player select')) {
      if (el.closest('#drop') || el.id === 'model') continue;
      if (!on) { if (!el.disabled) { el.disabled = true; el.dataset.noSong = '1'; } }
      else if (el.dataset.noSong) { el.disabled = false; delete el.dataset.noSong; }
    }
    document.querySelector('.player').classList.toggle('noSong', !on);
  }
  const noSong = () => document.querySelector('.player').classList.contains('noSong');

  let selectSeq = 0;
  async function selectTrack(i, autoplay, autoSep = true) {
    const item = state.playlist[i];
    if (!item) return;
    const seq = ++selectSeq;
    if (state.playing) { nodes.forEach(stopSrc); state.playing = false; }
    if (i !== state.index) resetCycle();
    state.index = i;
    state.pausedAt = 0;
    hideError();
    $('title').textContent = item.title || item.name;
    $('meta').textContent = [item.artist, item.album].filter(Boolean).join(' ／ ') || item.name;
    renderPlaylist();
    trimMemory();
    setTracks([], false);
    updateTransport();
    updateSepUI();
    $('sepStatus').textContent = t('読み込み中…');
    try {
      await decodeItem(item);
    } catch (e) {
      if (seq === selectSeq) { showError(`${item.name}: ${t('この形式は再生できません')}`); $('sepBox').hidden = true; }
      return;
    }
    if (seq !== selectSeq) return;
    if (noSong()) setControlsEnabled(true);
    showCurrentTracks();
    updateTransport();
    if (autoSep) maybeSeparate(item);
    else loadSavedStems(item, modelId()).then((found) => { if (found && seq === selectSeq) { showCurrentTracks(); updateSepUI(); } });
    updateSepUI();
    if (autoplay) play();
  }

  function addFiles(files) {
    const list = [...files].filter((f) => /^audio\//.test(f.type) || /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|webm)$/i.test(f.name));
    if (!list.length) return;
    Promise.all(list.map((f) => f.arrayBuffer().then((buffer) => ({ name: f.name, buffer })))).then((items) => {
      FileStore.put('mp3', items).then(refreshSaved);
      const first = mergeIntoPlaylist(items);
      selectTrack(first, true);
    });
  }

  // Adds files (a same-name file replaces the old entry); returns the index of the first one
  function mergeIntoPlaylist(items) {
    let first = -1;
    for (const f of items) {
      const tags = readTags(f.buffer);
      const entry = { id: nextId++, name: f.name, buffer: f.buffer, title: tags.title, artist: tags.artist, album: tags.album, audio: null };
      const at = state.playlist.findIndex((p) => p.name === f.name);
      if (at >= 0) {
        for (const k of [...cache.keys()]) if (k.startsWith(state.playlist[at].id + '|')) cache.delete(k);
        state.playlist[at] = entry;
        if (first < 0) first = at;
      } else {
        state.playlist.push(entry);
        if (first < 0) first = state.playlist.length - 1;
      }
    }
    return first;
  }

  function renderPlaylist() {
    const box = $('playlistBox'), ol = $('playlist');
    box.hidden = state.playlist.length === 0;
    ol.innerHTML = '';
    state.playlist.forEach((it, i) => {
      const li = document.createElement('li');
      li.textContent = it.title ? `${it.title}${it.artist ? ' — ' + it.artist : ''}` : it.name;
      if (i === state.index) li.className = 'current';
      li.addEventListener('click', () => selectTrack(i, true));
      ol.appendChild(li);
    });
  }

  // ID3v2 title / artist / album (MP3)
  function readTags(buffer) {
    const out = {};
    try {
      const b = new Uint8Array(buffer);
      if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return out;
      const ver = b[3];
      const syncsafe = (o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
      const size = syncsafe(6);
      let p = 10;
      if (b[5] & 0x40) p += ver === 4 ? syncsafe(10) : ((b[10] << 24) | (b[11] << 16) | (b[12] << 8) | b[13]) + 4;
      const end = Math.min(b.length, 10 + size);
      const want = ver === 2 ? { TT2: 'title', TP1: 'artist', TAL: 'album' } : { TIT2: 'title', TPE1: 'artist', TALB: 'album' };
      while (p + (ver === 2 ? 6 : 10) <= end) {
        let id, len, hdr;
        if (ver === 2) {
          id = String.fromCharCode(b[p], b[p + 1], b[p + 2]);
          len = (b[p + 3] << 16) | (b[p + 4] << 8) | b[p + 5];
          hdr = 6;
        } else {
          id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
          len = ver === 4 ? syncsafe(p + 4) : ((b[p + 4] << 24) | (b[p + 5] << 16) | (b[p + 6] << 8) | b[p + 7]);
          hdr = 10;
        }
        if (!/^[A-Z0-9]+$/.test(id) || len <= 0) break;
        if (want[id]) out[want[id]] = decodeText(b.subarray(p + hdr, p + hdr + len));
        p += hdr + len;
      }
    } catch (e) { /* no tags */ }
    return out;
  }

  function decodeText(d) {
    if (!d.length) return '';
    const enc = d[0], body = d.subarray(1);
    let s;
    if (enc === 1 || enc === 2) {
      let le = enc === 1, start = 0;
      if (enc === 1 && body[0] === 0xFE && body[1] === 0xFF) { le = false; start = 2; } else if (enc === 1 && body[0] === 0xFF && body[1] === 0xFE) start = 2;
      s = new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(body.subarray(start));
    } else if (enc === 3) s = new TextDecoder('utf-8').decode(body);
    else {
      try { s = new TextDecoder('shift_jis', { fatal: true }).decode(body); } catch (e) { s = new TextDecoder('latin1').decode(body); }
    }
    return s.replace(/\0[\s\S]*$/, '').trim();
  }

  // ---------- saved files ----------
  function refreshSaved() { FileStore.getAll('mp3').then((list) => showSaved(list.length)); }
  let savedCount = 0;
  function showSaved(n) {
    savedCount = n;
    const b = $('forget');
    b.hidden = n === 0;
    b.textContent = t('覚えたファイルを消す（{n} 曲）', { n });
  }

  function restoreSaved() {
    FileStore.getAll('mp3').then((list) => {
      showSaved(list.length);
      if (!list.length || state.playlist.length) return;
      mergeIntoPlaylist(list);
      selectTrack(0, false, false);
    });
  }

  // ---------- waveform ----------
  let waveDirty = true, wavePeaks = null, wavePeaksKey = '';
  const LANE_H = 46;

  function computePeaks(width) {
    const key = state.tracks.map((tr) => tr.key).join(',') + ':' + width + ':' + (state.tracks[0] ? state.tracks[0].buffer.length : 0) + ':' + (state.tracks[0] && state.tracks[0].buffer === (current() && current().audio));
    if (key === wavePeaksKey && wavePeaks) return wavePeaks;
    wavePeaksKey = key;
    wavePeaks = state.tracks.map((tr) => {
      const b = tr.buffer, n = b.length;
      const chs = [];
      for (let c = 0; c < Math.min(2, b.numberOfChannels); c++) chs.push(b.getChannelData(c));
      const out = new Float32Array(width);
      for (let x = 0; x < width; x++) {
        const s0 = Math.floor((x * n) / width), s1 = Math.floor(((x + 1) * n) / width);
        let m = 0;
        for (const d of chs) for (let i = s0; i < s1; i += 4) { const v = d[i] < 0 ? -d[i] : d[i]; if (v > m) m = v; }
        out[x] = m;
      }
      return out;
    });
    return wavePeaks;
  }

  function drawWave() {
    const cv = $('wave');
    const w = cv.clientWidth;
    const lanes = Math.max(1, state.tracks.length);
    const h = lanes * LANE_H;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.height = h + 'px';
      waveDirty = true;
    }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (waveDirty) {
      waveDirty = false;
      if (!waveBase || waveBase.width !== cv.width || waveBase.height !== cv.height) {
        waveBase = document.createElement('canvas');
        waveBase.width = cv.width; waveBase.height = cv.height;
      }
      const bg = waveBase.getContext('2d');
      bg.setTransform(dpr, 0, 0, dpr, 0, 0);
      bg.clearRect(0, 0, w, h);
      if (state.tracks.length) {
        const cols = Math.max(1, Math.floor(w));
        const peaks = computePeaks(cols);
        state.tracks.forEach((tr, li) => {
          const info = STEM_INFO[tr.key] || { color: '#ccc', label: tr.key };
          const on = pref(tr.key).on;
          const y0 = li * LANE_H, mid = y0 + LANE_H / 2;
          bg.globalAlpha = on ? 0.9 : 0.25;
          bg.fillStyle = info.color;
          const pk = peaks[li];
          for (let x = 0; x < cols; x++) {
            const a = Math.min(1, pk[x]) * (LANE_H / 2 - 3);
            bg.fillRect(x, mid - a, 1, Math.max(1, a * 2));
          }
          bg.globalAlpha = 1;
          bg.fillStyle = on ? 'rgba(232,233,238,.85)' : 'rgba(140,144,160,.6)';
          bg.font = '11px system-ui, sans-serif';
          bg.fillText(t(info.label), 6, y0 + 13);
          if (li > 0) { bg.fillStyle = 'rgba(255,255,255,.06)'; bg.fillRect(0, y0, w, 1); }
        });
      }
    }
    g.clearRect(0, 0, w, h);
    if (waveBase) g.drawImage(waveBase, 0, 0, w, h);
    const d = duration();
    if (d > 0) {
      const x = (position() / d) * w;
      g.fillStyle = 'rgba(0,0,0,.35)';
      g.fillRect(0, 0, x, h);
      g.fillStyle = '#fff';
      g.fillRect(Math.round(x), 0, 1, h);
    }
  }
  let waveBase = null;

  // ---------- UI loop ----------
  function frame() {
    const d = duration();
    if (state.playing && d > 0 && position() >= d - 0.01) onSongEnd();
    const pos = position();
    $('elapsed').textContent = fmt(pos);
    if (!state.seekDrag) $('seek').value = pos;
    nodes.forEach((n, i) => {
      const c = cardEls[i];
      if (!c) return;
      let peak = 0;
      if (state.playing) {
        n.analyser.getFloatTimeDomainData(n.data);
        for (let k = 0; k < n.data.length; k++) { const v = Math.abs(n.data[k]); if (v > peak) peak = v; }
      }
      const lvl = Math.min(1, peak);
      c.shown = Math.max(lvl, c.shown * 0.88);
      c.bar.style.height = (c.shown * 100).toFixed(1) + '%';
    });
    drawWave();
    requestAnimationFrame(frame);
  }

  // ---------- errors ----------
  function showError(msg) { const e = $('error'); e.textContent = msg; e.hidden = false; }
  function hideError() { $('error').hidden = true; }

  // ---------- model menu ----------
  function buildModelMenu() {
    const sel = $('model');
    const saved = localStorage.getItem('stemModel');
    sel.innerHTML = '';
    for (const m of MODELS) {
      const o = document.createElement('option');
      o.value = m.id;
      o.textContent = `${t(m.name)}${I18N.lang === 'en' ? ' · ' : '・'}${Math.round(m.bytes / 1e6)} MB`;
      o.title = t(m.note);
      sel.appendChild(o);
    }
    sel.value = MODELS.some((m) => m.id === saved) ? saved : MODELS[0].id;
    const ul = $('modelCredits');
    ul.innerHTML = '';
    for (const m of MODELS) {
      const li = document.createElement('li');
      const a = document.createElement('a');
      a.href = m.page; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = t(m.name);
      li.appendChild(a);
      li.appendChild(document.createTextNode(I18N.lang === 'en' ? `: ${t(m.note)}. ${m.credit}` : `：${t(m.note)}。${m.credit}`));
      ul.appendChild(li);
    }
  }

  // ---------- init ----------
  function init() {
    buildModelMenu();
    $('play').addEventListener('click', () => (state.playing ? pause() : play()));
    $('stop').addEventListener('click', stop);
    $('prev').addEventListener('click', () => { if (state.index > 0) selectTrack(state.index - 1, true); });
    $('next').addEventListener('click', () => { if (state.index < state.playlist.length - 1) selectTrack(state.index + 1, true); });
    $('volume').addEventListener('input', () => { if (master) master.gain.value = $('volume').value / 100; });
    const seek = $('seek');
    seek.addEventListener('input', () => { state.seekDrag = true; $('elapsed').textContent = fmt(Number(seek.value)); });
    seek.addEventListener('change', () => { state.seekDrag = false; seekTo(Number(seek.value)); });
    $('model').addEventListener('change', () => {
      localStorage.setItem('stemModel', modelId());
      resetCycle();
      const it = current();
      showCurrentTracks();
      if (it && it.audio) maybeSeparate(it, false, true);
      updateSepUI();
    });
    $('sepCancel').addEventListener('click', () => {
      if (!job) return;
      job.item.sepSkip = job.modelId;
      cancelJob();
      updateSepUI();
    });
    $('sepRetry').addEventListener('click', () => { const it = current(); if (it) { it.sepError = null; maybeSeparate(it, false, true); } });
    for (const id of ['cycleMode', 'cyclePattern']) {
      const v = localStorage.getItem(id === 'cycleMode' ? 'stemCycle' : 'stemCyclePattern');
      if (v && [...$(id).options].some((o) => o.value === v)) $(id).value = v;
      $(id).addEventListener('change', onCycleSettingsChanged);
    }
    updateCycleStatus();
    $('allOn').addEventListener('click', () => setAll(true));
    $('allOff').addEventListener('click', () => setAll(false));
    $('quietOff').addEventListener('click', () => setQuietOff(!state.quietOff));
    $('wave').addEventListener('click', (e) => {
      const d = duration();
      if (!d) return;
      const r = e.currentTarget.getBoundingClientRect();
      seekTo(((e.clientX - r.left) / r.width) * d);
    });

    const drop = $('drop');
    ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'drop' || e.target === document.documentElement) drop.classList.remove('over'); }));
    document.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
    $('file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('forget').addEventListener('click', () => {
      if (!confirm(t('このブラウザに覚えたファイルと分離結果を消しますか？（いまのプレイリストはこのまま残ります）'))) return;
      FileStore.clear(STEM_STORE).then(() => state.playlist.forEach((it) => { it.noSaved = null; }));
      FileStore.clear('mp3').then(() => showSaved(0));
    });

    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(tag) && e.key === ' ') return;
      if (/^(SELECT|TEXTAREA)$/.test(tag)) return;
      if (e.key === ' ') { e.preventDefault(); if (!$('play').disabled) (state.playing ? pause() : play()); }
      else if (noSong()) { /* nothing loaded yet */ }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); seekTo(position() - 5); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); seekTo(position() + 5); }
      else if (/^Digit[1-9]$/.test(e.code) && !noSong() && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const i = Number(e.code.slice(5)) - 1;
        if (e.shiftKey) soloTrack(i); else toggleTrack(i);
      }
    });

    I18N.onChange(() => { buildModelMenu(); buildCards(); updateSepUI(); showSaved(savedCount); waveDirty = true; });
    window.addEventListener('resize', () => { waveDirty = true; });
    updateTransport();
    setControlsEnabled(false);
    restoreSaved();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
