// UI for the PSF player page
(function () {
  'use strict';

  const { PSFEmu, buildImage, SAMPLE_RATE } = window.PSF;
  const { PSFRollData, PSFScanner, FRAME_SEC } = window.PSFScan;
  const { Spectrogram } = window.SPCViz;
  const { PianoRoll } = window.SPCRoll;
  const t = window.I18N.t;
  const $ = (id) => document.getElementById(id);
  const VERSION = (document.querySelector('.version') || {}).textContent || '';
  const CH = 24;
  const ALL = (1 << CH) - 1;
  const QUIET_GAIN = 0.1; // level of OFF channels while "OFF を小さく鳴らす" is on

  // 24 evenly spaced hues, as hex (the roll and FFT views need hex colors)
  function hslHex(h, s, l) {
    const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
    const f = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
    return '#' + [f(0), f(8), f(4)].map((x) => x.toString(16).padStart(2, '0')).join('');
  }
  const COLORS = Array.from({ length: CH }, (_, i) => hslHex((i * 360) / CH, 0.75, 0.62));

  const state = {
    ctx: null, node: null, gain: null,
    emu: null, playing: false,
    enabled: new Array(CH).fill(true),
    chVol: new Array(CH).fill(100), // per-channel volume (%)
    quietOff: false,
    playlist: [],       // { name, buffer, title }
    libs: new Map(),    // lower-case name -> ArrayBuffer (every dropped file)
    index: -1,
    sync: null, lastPos: 0,
    seeking: false, seekToken: 0, seekDragging: false,
    loadToken: 0,
    analysis: null, anaToken: 0, worker: null,
    rollData: null,
    vizTab: 'roll',
    rs: { pos: 0, ratio: 1, prevL: 0, prevR: 0, curL: 0, curR: 0, tl: new Float32Array(1), tr: new Float32Array(1) },
  };

  let spectro = null;
  let roll = null;

  // ---------- channels ----------
  const channelEls = [];
  function buildChannels() {
    const box = $('channels');
    for (let i = 0; i < CH; i++) {
      const el = document.createElement('div');
      el.className = 'ch on';
      el.style.setProperty('--ch-color', COLORS[i]);
      el.innerHTML =
        `<div class="num">${i + 1}</div>` +
        `<div class="mv"><div class="meter"><i></i></div>` +
        `<input class="chVol" type="range" min="0" max="400" step="5" value="100" title="${t('音量（ダブルクリックで 100% に戻す）')}"></div>` +
        `<div class="chVolVal">100%</div>` +
        `<div class="btns"><button class="toggle" title="ON/OFF"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg></button><button class="soloBtn" title="${t('ソロ')}">S</button></div>`;
      el.querySelector('.toggle').addEventListener('click', () => toggleChannel(i));
      el.querySelector('.soloBtn').addEventListener('click', () => soloChannel(i));
      const vol = el.querySelector('.chVol'), volVal = el.querySelector('.chVolVal');
      const setVol = (v) => {
        state.chVol[i] = v;
        vol.value = v;
        volVal.textContent = v + '%';
        setMuteFromEnabled();
      };
      vol.addEventListener('input', () => setVol(Number(vol.value)));
      vol.addEventListener('dblclick', () => setVol(100));
      vol.addEventListener('keydown', (e) => { if (e.key.startsWith('Arrow')) e.stopPropagation(); });
      box.appendChild(el);
      channelEls.push({ el, bar: el.querySelector('.meter i'), btn: el.querySelector('.toggle'), shown: 0 });
    }
  }

  function setMuteFromEnabled() {
    if (state.instMode) {
      // only the instrument switches apply; every channel plays at 100%
      if (state.emu) {
        state.emu.setGains(state.enabled.map(() => 1));
        state.emu.setMuteMask(0);
        state.emu.setInstGains(inst.gains(state.quietOff, QUIET_GAIN));
      }
      roll.srcOnKey = inst.onKey() + (state.quietOff ? 'q' : '');
      return;
    }
    if (roll) { roll.srcOn = null; roll.srcOnKey = ''; }
    if (state.emu) state.emu.setInstGains(null);
    let mask = 0;
    const gains = state.chVol.map((v, i) => {
      const g = v / 100;
      if (state.enabled[i]) return g;
      if (state.quietOff) return g * QUIET_GAIN;
      mask |= 1 << i;
      return 0;
    });
    if (state.emu) { state.emu.setGains(gains); state.emu.setMuteMask(mask); }
  }

  function updateChannelUI() {
    if (inst) inst.updateUI();
    const onCount = state.enabled.filter(Boolean).length;
    channelEls.forEach((c, i) => {
      const on = state.enabled[i];
      c.el.classList.toggle('on', on);
      c.el.classList.toggle('solo', on && onCount === 1);
    });
  }

  function applyMute() { setMuteFromEnabled(); updateChannelUI(); }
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
    setMuteFromEnabled();
  }

  // Solo the previous / next channel that sounds in this song (wraps around)
  function stepSolo(dir) {
    const n = state.enabled.length, used = usedChannels();
    const on = state.enabled.flatMap((e, i) => (e ? [i] : []));
    const cur = on.length === 1 ? on[0] : (dir > 0 ? -1 : n);
    for (let k = 1; k <= n; k++) {
      const i = (((cur + dir * k) % n) + n) % n;
      if (used & (1 << i)) {
        state.enabled = state.enabled.map((_, j) => j === i);
        applyMute();
        return;
      }
    }
  }

  // Instrument merges made by hand ("楽器ごと"), saved per song in the browser
  function mergeStoreKey() {
    const item = state.playlist[state.index];
    return item ? 'spcwp.instMerge.' + item.name : null;
  }
  function loadMerges() {
    try { return JSON.parse(localStorage.getItem(mergeStoreKey()) || '[]'); } catch (e) { return []; }
  }
  function saveMerges(list) {
    try {
      if (list.length) localStorage.setItem(mergeStoreKey(), JSON.stringify(list));
      else localStorage.removeItem(mergeStoreKey());
    } catch (e) { /* storage unavailable: keep for this session only */ }
  }
  function setMerges(list) {
    if (!state.rollData) return;
    state.rollData.manual = list;
    saveMerges(list);
    roll.renderKey = '';
    inst.sync(state.rollData);
    setMuteFromEnabled();
  }
  const mergeHooks = {
    onMerge: (srcs) => setMerges((state.rollData.manual || []).concat([srcs])),
    onReset: () => setMerges([]),
    hasManual: () => !!(state.rollData && state.rollData.manual && state.rollData.manual.length),
  };

  // ---------- instrument mode ("音色ごと": ON/OFF by instrument instead of by channel) ----------
  let inst = null;
  function setInstMode(on) {
    if (cycle.current) stopCycle(true); // the shuffle restarts on the new unit
    state.instMode = on;
    $('channels').hidden = on;
    $('instruments').hidden = !on;
    updateUnitLabels();
    roll.srcOn = on ? (src) => inst.isOn(src) : null;
    if (on) inst.sync(state.rollData);
    cycle.key = '';
    resetCycleBoundary();
    updateCycleControls();
    setMuteFromEnabled();
    inst.renderBar();
  }

  // Panel title and step buttons follow the ON/OFF unit (channel / instrument)
  // Panel title, step buttons and shuffle labels follow the ON/OFF unit (channel / instrument / group)
  const UNIT_TEXT = {
    channel: ['チャンネル', '◀ 前のチャンネル', '次のチャンネル ▶', '鳴っていないチャンネルは飛ばして、1 つ前のチャンネルをソロにします', '鳴っていないチャンネルは飛ばして、1 つ次のチャンネルをソロにします',
      'ランダムチャネル', 'ループするたびにチャネルの ON/OFF パターンを切り替えます', 'チャネルパターン', '1 チャネルごと', 'チャネルの全組み合わせ'],
    sample: ['音色', '◀ 前の音色', '次の音色 ▶', '1 つ前の音色をソロにします', '1 つ次の音色をソロにします',
      'ランダム音色', 'ループするたびに音色の ON/OFF パターンを切り替えます', '音色パターン', '1 音色ごと', '音色の全組み合わせ'],
    inst: ['楽器', '◀ 前の楽器', '次の楽器 ▶', '1 つ前の楽器をソロにします', '1 つ次の楽器をソロにします',
      'ランダム楽器', 'ループするたびに楽器の ON/OFF パターンを切り替えます', '楽器パターン', '1 楽器ごと', '楽器の全組み合わせ'],
  };
  function unitKind() { return state.instMode ? inst.mode : 'channel'; }
  function updateUnitLabels() {
    const [title, prev, next, prevT, nextT, cyc, cycT, pat, solo, all] = UNIT_TEXT[unitKind()].map((x) => t(x));
    $('chTitle').textContent = title;
    $('prevCh').textContent = prev;
    $('nextCh').textContent = next;
    $('prevCh').title = prevT;
    $('nextCh').title = nextT;
    $('cycleLabel').textContent = cyc;
    $('cycleLabel').parentNode.title = cycT;
    $('patternLabel').textContent = pat;
    $('patSolo').textContent = solo;
    $('patAll').textContent = all;
  }

  function updateCycleControls() {
    const off = $('repeatMode').value === 'once';
    $('cycleMode').disabled = off;
    $('cyclePattern').disabled = off;
    updateCycleStatus();
  }

  const ALL_ON = new Array(CH).fill(true);

  // ---------- pattern cycling (channel shuffle / instrument shuffle) ----------
  // Each loop iteration (or each restart) switches to the next ON/OFF pattern of the shown unit:
  // channels, or (in "音色ごと") the instruments in the panel.
  const CYCLE_MAX_ENUM = 12; // above this many units, "every combination" picks random subsets
  const MAX_INST_UNITS = 30; // instruments beyond this stay ON (bit masks)
  const cycle = { key: '', list: [], idx: -1, bag: [], current: 0, nextB: null, randomSubsets: false, used: 0, n: 0 };

  function cycleActive() { return $('cycleMode').value !== 'off' && $('repeatMode').value !== 'once'; }
  function usedChannels() { return (state.rollData && state.rollData.used) || ((2 ** state.enabled.length) - 1); }
  function unitCount() { return state.instMode ? Math.min(MAX_INST_UNITS, inst.list.length) : state.enabled.length; }
  function usedUnits() {
    const n = unitCount(), all = (2 ** n) - 1;
    return state.instMode ? all : usedChannels() & all;
  }
  const popcount = (m) => { let c = 0; while (m) { c += m & 1; m >>>= 1; } return c; };

  function buildPatterns() {
    const used = usedUnits(), n = unitCount();
    const type = $('cyclePattern').value;
    const key = (state.instMode ? 'i' : 'c') + used + ':' + type;
    if (key === cycle.key) return;
    cycle.key = key;
    cycle.used = used;
    cycle.n = n;
    cycle.randomSubsets = false;
    const list = [], bits = [];
    for (let v = 0; v < n; v++) if (used & (1 << v)) bits.push(v);
    if (type === 'solo') {
      for (const v of bits) list.push(1 << v);
    } else if (bits.length <= CYCLE_MAX_ENUM) {
      for (let m = 1; m < (1 << bits.length); m++) {
        let mask = 0;
        bits.forEach((v, j) => { if (m & (1 << j)) mask |= 1 << v; });
        list.push(mask);
      }
      list.sort((a, b) => popcount(a) - popcount(b) || a - b);
    } else {
      cycle.randomSubsets = true; // too many combinations to list
    }
    cycle.list = list;
    cycle.idx = -1;
    cycle.bag = [];
  }

  function randomSubset() {
    let m = 0;
    for (let tries = 0; tries < 100 && (!m || m === cycle.current); tries++) {
      m = 0;
      for (let v = 0; v < cycle.n; v++) if ((cycle.used & (1 << v)) && Math.random() < 0.5) m |= 1 << v;
    }
    return m;
  }

  // Next pattern mask, or 0 when there is nothing to switch yet (e.g. instruments still being collected)
  function nextPattern() {
    buildPatterns();
    if (!cycle.used) return 0;
    if (cycle.randomSubsets) { cycle.idx++; return randomSubset(); }
    const list = cycle.list;
    if (!list.length) return 0;
    if ($('cycleMode').value === 'random') {
      if (!cycle.bag.length) {
        const bag = list.slice();
        for (let i = bag.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [bag[i], bag[j]] = [bag[j], bag[i]];
        }
        // avoid hearing the same pattern twice in a row across bag refills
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

  // Apply a pattern to the emulator now; update the UI when it becomes audible.
  function applyPattern(mask, uiDelaySec = 0) {
    if (!mask) return;
    cycle.current = mask;
    if (state.instMode) inst.setMask(mask, cycle.n);
    else state.enabled = state.enabled.map((_, v) => !!(mask & (1 << v)));
    setMuteFromEnabled();
    const show = () => { updateChannelUI(); updateCycleStatus(); };
    if (uiDelaySec > 0.02) setTimeout(show, uiDelaySec * 1000); else show();
  }

  // Every pattern has had its loop: the playlist moves on (wrapping round) instead of starting the patterns over
  function cycleFinished() {
    if (!cycle.current || cycle.randomSubsets || !cycle.list.length || state.playlist.length < 2) return false;
    return $('cycleMode').value === 'random' ? !cycle.bag.length : cycle.idx >= cycle.list.length - 1;
  }

  // At a loop boundary: switch to the next song once it is heard (the emulator renders a little ahead)
  function advanceAfterCycle() {
    if (!cycleFinished()) return false;
    if (cycle.leaving) return true;
    cycle.leaving = true;
    const from = state.index, next = (state.index + 1) % state.playlist.length;
    const delay = Math.max(0, (state.emu.samplesPlayed - playPos()) / SAMPLE_RATE);
    setTimeout(() => { if (state.index === from && state.playing) selectTrack(next, true); }, delay * 1000);
    return true;
  }

  function switchPattern() {
    const delay = Math.max(0, (state.emu.samplesPlayed - playPos()) / SAMPLE_RATE);
    applyPattern(nextPattern(), delay);
  }

  // Next loop boundary (game loop mode) after the given emulator position
  function computeNextBoundary(sp) {
    const l = loopInfo();
    if (!l) return null;
    const end = Math.round(l.end * SAMPLE_RATE), len = Math.round(l.len * SAMPLE_RATE);
    if (sp <= end) return end;
    return end + Math.ceil((sp - end) / len) * len;
  }

  function resetCycleBoundary() { cycle.nextB = null; }

  // Turn every unit of the shown kind back on (the caller applies it to the emulator)
  function allUnitsOn() {
    if (state.instMode) inst.setMask(-1, MAX_INST_UNITS);
    else state.enabled = state.enabled.map(() => true);
  }

  // Song starts over (new track / stop): first pass plays everything again
  function restartCycle() {
    cycle.leaving = false;
    if (!cycleActive()) return;
    cycle.key = '';
    cycle.current = 0;
    cycle.idx = -1;
    cycle.bag = [];
    allUnitsOn();
    updateCycleStatus();
  }

  function stopCycle(restoreAll) {
    cycle.current = 0;
    cycle.idx = -1;
    cycle.bag = [];
    if (restoreAll) { allUnitsOn(); applyMute(); }
    updateCycleStatus();
  }

  function onCycleSettingsChanged() {
    updateCycleControls();
    cycle.key = '';
    if (!cycleActive()) {
      if (cycle.current) stopCycle(true);
      return;
    }
    resetCycleBoundary();
    // start right away when switched on (or when the pattern type changes) during playback
    if (state.emu) applyPattern(nextPattern());
    updateCycleStatus();
  }

  const unitList = (mask) => {
    const out = [];
    for (let v = 0; v < cycle.n; v++) {
      if (!(mask & (1 << v))) continue;
      out.push(state.instMode ? inst.label(inst.list[v]) : v + 1);
    }
    return (state.instMode ? '' : 'ch ') + out.join('+');
  };

  function updateCycleStatus() {
    const el = $('cycleStatus');
    if (!cycleActive()) { el.textContent = ''; return; }
    let progress;
    if (cycle.randomSubsets) progress = t('ランダムな組み合わせ・{n} 回目', { n: cycle.idx + 1 });
    else if ($('cycleMode').value === 'random') progress = t('ランダム・一巡まであと {n}', { n: cycle.bag.length });
    else progress = `${cycle.idx + 1}/${cycle.list.length}`;
    el.textContent = cycle.current
      ? `${unitList(cycle.current)}（${progress}）`
      : t({ channel: '1 周目は全チャネル、次のループから切り替えます', sample: '1 周目は全音色、次のループから切り替えます', inst: '1 周目は全楽器、次のループから切り替えます' }[unitKind()]);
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

  function onAudio(ev) {
    const outL = ev.outputBuffer.getChannelData(0), outR = ev.outputBuffer.getChannelData(1);
    const n = outL.length;
    const emu = state.emu;
    if (!state.playing || !emu || state.seeking) { outL.fill(0); outR.fill(0); return; }
    const playTime = typeof ev.playbackTime === 'number' ? ev.playbackTime : state.ctx.currentTime + n / state.ctx.sampleRate;
    state.sync = { start: emu.samplesPlayed, time: playTime };

    // pattern switching at loop boundaries (game loop mode)
    const cycling = cycleActive() && $('repeatMode').value === 'game';
    if (cycling && cycle.nextB === null) cycle.nextB = computeNextBoundary(emu.samplesPlayed);
    const checkBoundary = () => {
      if (cycling && cycle.nextB !== null && emu.samplesPlayed >= cycle.nextB) {
        if (!advanceAfterCycle()) switchPattern();
        cycle.nextB = computeNextBoundary(emu.samplesPlayed + 1);
      }
    };

    const startSec = emu.samplesPlayed / SAMPLE_RATE;
    if (state.rs.ratio === 1) {
      let off = 0;
      while (off < n) {
        checkBoundary();
        let cnt = n - off;
        if (cycling && cycle.nextB !== null) cnt = Math.max(1, Math.min(cnt, cycle.nextB - emu.samplesPlayed));
        emu.renderFloat(outL, outR, cnt, off);
        off += cnt;
      }
    } else {
      const rs = state.rs;
      for (let i = 0; i < n; i++) {
        while (rs.pos >= 1) {
          checkBoundary();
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

    // fade-out and end of song (when not looping like the game)
    const ending = activeEnding();
    if (ending) {
      const endSec = emu.samplesPlayed / SAMPLE_RATE;
      const { len, fade } = ending;
      if (startSec >= len + fade) {
        outL.fill(0); outR.fill(0);
        state.playing = false;
        setTimeout(onSongEnd, 0);
        return;
      }
      if (endSec > len) {
        for (let i = 0; i < n; i++) {
          const tt = startSec + (endSec - startSec) * (i / n);
          const g = tt <= len ? 1 : fade > 0 ? Math.max(0, 1 - (tt - len) / fade) : 0;
          outL[i] *= g; outR[i] *= g;
        }
      }
    }
  }

  // Where to stop when not looping: the length tag first, then the analysed loop/end point
  function songEnding() {
    const info = state.emu.info;
    if (info.lengthSec > 0) return { len: info.lengthSec, fade: info.fadeSec };
    const r = state.analysis && state.analysis.result;
    if (r && r.type === 'loop') return { len: r.loopEnd / SAMPLE_RATE, fade: 5 };
    if (r && r.type === 'end') return { len: r.end / SAMPLE_RATE + 1, fade: 0 };
    return null;
  }

  // Where playback stops: always when not looping like the game; in game mode only for a song with no loop
  // (then the playlist moves on). A song that never repeated stops where the scan gave up, unless it has a length tag.
  function activeEnding() {
    if ($('repeatMode').value !== 'game') return songEnding();
    const r = state.analysis && state.analysis.result;
    if (!r || r.type === 'loop') return null;
    if (r.type === 'none' && !(state.emu.info.lengthSec > 0)) return { len: r.scanned / SAMPLE_RATE, fade: 5 };
    return songEnding();
  }

  function loopInfo() {
    const r = state.analysis && state.analysis.result;
    if (!r || r.type !== 'loop') return null;
    const start = r.loopStart / SAMPLE_RATE, end = r.loopEnd / SAMPLE_RATE;
    return { start, end, len: end - start };
  }

  // Position on the seek bar: after the first loop, wrap back into the loop section
  function barSec(sec) {
    const l = loopInfo();
    if (l && sec >= l.end) return l.start + ((sec - l.start) % l.len);
    return sec;
  }

  // ---------- background analysis ----------
  function stopAnalysis() {
    state.anaToken++;
    if (state.worker) { state.worker.terminate(); state.worker = null; }
    state.analysis = null;
    state.rollData = null;
    $('loopMark').hidden = true;
    $('anaStatus').textContent = '';
    updateUnused();
  }

  function startAnalysis(image, emu) {
    stopAnalysis();
    const token = state.anaToken;
    state.analysis = { pos: 0, result: null };
    state.rollData = new PSFRollData();
    inst.reset();
    state.rollData.manual = loadMerges();
    roll.renderKey = '';

    const onData = (d) => {
      if (token !== state.anaToken) return;
      for (const s of d.snaps) if (s.k > 0 && !emu.snaps[s.k]) emu.snaps[s.k] = s.state;
      if (d.roll && (d.roll.count || d.roll.samples.length)) state.rollData.append(d.roll);
      state.analysis.pos = d.pos;
      if (d.result) {
        state.analysis.result = d.result;
        state.rollData.complete = true; // every instrument that will ever sound is known now
        state.rollData.version++;
        if (state.worker) { state.worker.terminate(); state.worker = null; }
      }
      updateAnalysisUI();
    };

    const runInline = () => {
      if (token !== state.anaToken) return;
      const scanner = new PSFScanner(image);
      let sent = 1;
      const tick = () => {
        if (token !== state.anaToken) return;
        let result = null;
        const t0 = performance.now();
        // keep slices short: this shares the thread with audio output
        while (!result && performance.now() - t0 < 6) result = scanner.step(SAMPLE_RATE / 50);
        const snaps = scanner.snapshotsFrom(sent);
        if (snaps.length) sent = snaps[snaps.length - 1].k + 1;
        onData({ pos: scanner.position, snaps, roll: scanner.takeRoll(), result });
        if (!result) setTimeout(tick, 4);
      };
      tick();
    };

    try {
      const w = new Worker('js/psf/psf-scan-worker.js?v=' + VERSION);
      w.onmessage = (e) => onData(e.data);
      w.onerror = (e) => {
        e.preventDefault();
        w.terminate();
        if (state.worker === w) state.worker = null;
        runInline();
      };
      w.postMessage({ type: 'start', image });
      state.worker = w;
    } catch (e) {
      runInline();
    }
    updateAnalysisUI();
  }

  // After the scan, gray out channels that never sound in this song
  function updateUnused() {
    const r = state.analysis && state.analysis.result;
    const used = r && state.rollData ? state.rollData.used : null;
    channelEls.forEach((c, i) => {
      const unused = used !== null && !(used & (1 << i));
      c.el.classList.toggle('unused', unused);
      c.el.title = unused ? t('この曲では一度も鳴りません') : '';
    });
  }

  function updateAnalysisUI() {
    updateUnused();
    updateCycleStatus();
    const a = state.analysis;
    const el = $('anaStatus');
    if (!a) { el.textContent = ''; return; }
    const r = a.result;
    if (!r) {
      el.textContent = t('曲を解析中… {t} まで計算済み', { t: fmt(a.pos / SAMPLE_RATE) });
    } else if (r.type === 'loop') {
      const l = loopInfo();
      el.textContent = t('ループ: {a} → {b}（1ループ {len}）', { a: fmt(l.start), b: fmt(l.end), len: fmt(l.len) });
    } else if (r.type === 'end') {
      el.textContent = t('ループなし（{t} で終了）', { t: fmt(r.end / SAMPLE_RATE) });
    } else {
      el.textContent = t('ループを検出できませんでした（{t} まで計算済み）', { t: fmt(r.scanned / SAMPLE_RATE) });
    }
  }

  // Audible playback position in emulator samples
  function playPos() {
    const emu = state.emu;
    if (!emu) return 0;
    if (state.playing && state.sync && !state.seeking) {
      const ctx = state.ctx;
      const lat = ctx.outputLatency || ctx.baseLatency || 0;
      let pos = state.sync.start + (ctx.currentTime - lat - state.sync.time) * SAMPLE_RATE;
      if (pos > emu.samplesPlayed) pos = emu.samplesPlayed;
      if (pos < state.lastPos) pos = state.lastPos;
      state.lastPos = pos;
    }
    return state.lastPos;
  }

  function onSongEnd() {
    const mode = $('repeatMode').value;
    // game mode ends only a song with no loop: it starts over with the next pattern (the playlist moves on once
    // every pattern has played); without pattern cycling the next song plays (wrapping round)
    if (mode === 'game' && !cycleActive() && state.playlist.length > 1) { selectTrack((state.index + 1) % state.playlist.length, true); return; }
    if (mode === 'restart' || mode === 'game') {
      state.emu.restart();
      resetPosition();
      if (cycleActive() && cycleFinished()) { selectTrack((state.index + 1) % state.playlist.length, true); return; }
      if (cycleActive()) applyPattern(nextPattern());
      else applyMute();
      state.playing = true;
      updateTransport();
    } else if (state.index < state.playlist.length - 1) {
      selectTrack(state.index + 1, true);
    } else {
      state.playing = false;
      state.emu.restart();
      resetPosition();
      applyMute();
      updateTransport();
    }
  }

  function resetPosition(pos = 0) {
    resetCycleBoundary();
    state.sync = null;
    state.lastPos = pos;
    state.rs.pos = 0;
    if (spectro) spectro.reset();
  }

  // ---------- playback control ----------
  function play() {
    if (!state.emu) return;
    ensureAudio();
    state.ctx.resume();
    state.sync = null;
    state.playing = true;
    updateTransport();
  }

  function pause() {
    playPos();
    state.playing = false;
    state.sync = null;
    updateTransport();
  }

  function stop() {
    if (!state.emu) return;
    state.seekToken++;
    state.seeking = false;
    state.playing = false;
    state.emu.restart();
    resetPosition();
    restartCycle();
    applyMute();
    $('seekStatus').textContent = '';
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
    const start = mergeIntoPlaylist(songs);
    renderPlaylist();
    if (state.index < 0 || !state.playing) selectTrack(start, true);
    window.FileStore.put('psf', [...read.filter((f) => !isSong(f.name)), ...songs]).then(refreshSaved);
  }

  // A song already in the playlist (same name) is replaced rather than added twice
  function mergeIntoPlaylist(list) {
    let first = -1;
    for (const f of list) {
      let i = state.playlist.findIndex((x) => x.name === f.name);
      if (i >= 0) state.playlist[i] = f; else i = state.playlist.push(f) - 1;
      if (first < 0) first = i;
    }
    return first;
  }

  // ---------- files remembered in this browser (songs and their .psflib) ----------
  async function restoreSaved() {
    const saved = await window.FileStore.getAll('psf');
    const songs = saved.filter((f) => isSong(f.name));
    showSaved(songs.length);
    if (!songs.length || state.playlist.length) return; // something was opened meanwhile
    for (const f of saved) if (!isSong(f.name)) state.libs.set(f.name.toLowerCase(), f.buffer);
    mergeIntoPlaylist(songs.map(({ name, buffer }) => ({ name, buffer })));
    renderPlaylist();
    selectTrack(0, false);
  }
  async function refreshSaved() { showSaved((await window.FileStore.getAll('psf')).filter((f) => isSong(f.name)).length); }
  function showSaved(n) {
    const b = $('forget');
    b.hidden = !n;
    b.dataset.n = n;
    b.textContent = t('覚えたファイルを消す（{n} 曲）', { n });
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

  // Until a file is loaded every control of the player is off (choosing files stays on)
  function setControlsEnabled(on) {
    for (const el of document.querySelectorAll('.player button, .player input, .player select')) {
      if (el.closest('#drop')) continue;
      if (!on) { if (!el.disabled) { el.disabled = true; el.dataset.noSong = '1'; } }
      else if (el.dataset.noSong) { el.disabled = false; delete el.dataset.noSong; }
    }
    document.querySelector('.player').classList.toggle('noSong', !on);
  }
  const noSong = () => document.querySelector('.player').classList.contains('noSong');

  async function selectTrack(i, autoplay) {
    if (i < 0 || i >= state.playlist.length) return;
    const token = ++state.loadToken;
    const item = state.playlist[i];
    state.playing = false;
    state.seekToken++;
    state.seeking = false;
    state.index = i;
    hideError();
    let image;
    try {
      image = await buildImage(item.buffer, async (name) => state.libs.get(String(name).toLowerCase()) || null);
    } catch (e) {
      if (token !== state.loadToken) return;
      stopAnalysis();
      state.emu = null;
      showError(e.message);
      $('title').textContent = item.name;
      $('meta').textContent = '';
      updateTransport();
      renderPlaylist();
      return;
    }
    if (token !== state.loadToken) return;
    const emu = new PSFEmu(image, { viz: true });
    state.emu = emu;
    if (noSong()) { setControlsEnabled(true); updateCycleControls(); }
    resetPosition();
    restartCycle();
    channelEls.forEach((c) => { c.shown = 0; });
    applyMute();
    const info = image.info;
    item.title = info.title || item.name;
    $('title').textContent = item.title;
    $('meta').textContent = [info.game, info.artist, info.year, info.psfby && ('PSF: ' + info.psfby)].filter(Boolean).join(' ／ ');
    $('length').textContent = info.lengthSec ? fmt(info.lengthSec + info.fadeSec) : '--:--';
    $('seekStatus').textContent = '';
    startAnalysis(image, emu);
    renderPlaylist();
    updateTransport();
    if (autoplay) play();
  }

  // ---------- seeking ----------
  function songDuration() {
    const emu = state.emu;
    if (!emu) return 0;
    const r = state.analysis && state.analysis.result;
    if (r && r.type === 'loop') return r.loopEnd / SAMPLE_RATE;
    if (r && r.type === 'end') return r.end / SAMPLE_RATE + 1;
    const info = emu.info;
    const len = info.lengthSec ? info.lengthSec + info.fadeSec : 60;
    const analysed = state.analysis ? state.analysis.pos / SAMPLE_RATE : 0;
    return Math.max(len, analysed, barSec(state.lastPos / SAMPLE_RATE));
  }

  async function seekTo(sec) {
    const emu = state.emu;
    if (!emu) return;
    const token = ++state.seekToken;
    const target = Math.max(0, Math.round(sec * SAMPLE_RATE));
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
    resetPosition(target);
    state.seeking = false;
  }

  // ---------- UI loop ----------
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }


  // Size the overlaid piano roll / FFT so that everything from the song title down to them fits on one screen
  function fitHeight() {
    const body = !$('rollBody').hidden ? $('rollBody') : $('fftBody');
    const top = body.getBoundingClientRect().top - document.querySelector('.player').getBoundingClientRect().top;
    return Math.round(Math.max(140, Math.min(380, window.innerHeight - top - 12)));
  }
  function refit() {
    const want = fitHeight();
    if (roll.mode === 'mix' && Math.abs(roll.height - want) >= 4) roll.layout();
    if (spectro.mode === 'mix' && Math.abs(spectro.height - want) >= 4) spectro.layout();
  }

  let fitTick = 0;
  function frame() {
    if (++fitTick % 20 === 0) refit();
    const emu = state.emu;
    if (emu) {
      const pos = playPos();
      const dur = songDuration();
      const seek = $('seek');
      if (Math.abs(seek.max - dur) > 0.05) seek.max = dur.toFixed(1);
      const shown = barSec(pos / SAMPLE_RATE);
      if (!state.seekDragging) {
        if (!state.seeking) seek.value = shown.toFixed(1);
        $('elapsed').textContent = fmt(state.seeking ? seek.value : shown);
      }
      const r = state.analysis && state.analysis.result;
      $('length').textContent = r && r.type !== 'none' ? fmt(dur)
        : emu.info.lengthSec ? fmt(emu.info.lengthSec + emu.info.fadeSec) : '--:--';
      const cached = r ? dur : emu.snapshotSeconds;
      $('seekCached').style.width = Math.min(100, (cached / dur) * 100) + '%';
      const l = loopInfo();
      const mark = $('loopMark');
      mark.hidden = !l;
      if (l) mark.style.left = (l.start / dur) * 100 + '%';

      const voices = emu.spu.v;
      const instLv = state.instMode ? new Map() : null;
      for (let i = 0; i < CH; i++) {
        const c = channelEls[i];
        const lv = state.playing && !state.seeking ? Math.min(1, voices[i].level / 12000) : 0;
        voices[i].level = 0;
        if (instLv) { const src = emu.voiceSrc(i); if (lv > (instLv.get(src) || 0)) instLv.set(src, lv); }
        c.shown = Math.max(lv, c.shown * 0.85);
        c.bar.style.height = (c.shown * 100).toFixed(1) + '%';
      }
      if (instLv) { inst.sync(state.rollData); inst.meter(instLv); }
      if (state.vizTab === 'fft') {
        if (!state.seeking) spectro.update(emu.spu, pos, state.instMode ? ALL_ON : state.enabled);
      } else if (state.rollData) {
        const playSec = state.seeking ? parseFloat(seek.value) : shown;
        const zoom = parseFloat($('zoom').value);
        let t0 = 0, t1 = dur;
        if (zoom > 0 && zoom < dur) {
          t0 = Math.min(Math.max(0, playSec - zoom / 2), dur - zoom);
          t1 = t0 + zoom;
        }
        roll.render(state.rollData, state.enabled, t0, t1);
        roll.drawOverlay(playSec, loopInfo());
      }
    }
    requestAnimationFrame(frame);
  }

  function setTab(tab) {
    state.vizTab = tab;
    $('tabRoll').classList.toggle('active', tab === 'roll');
    $('tabFft').classList.toggle('active', tab === 'fft');
    $('rollBody').hidden = tab !== 'roll';
    $('rollEmpty').hidden = tab !== 'roll';
    $('zoomBox').hidden = tab !== 'roll';
    $('groupBox').hidden = tab !== 'roll';
    $('rollLegend').hidden = tab !== 'roll' || roll.group === 'channel';
    $('fftBody').hidden = tab !== 'fft';
    $('fftBox').hidden = tab !== 'fft';
    if (tab === 'fft') spectro.layout(); else roll.layout();
  }

  function setView(mode) {
    $('viewMix').classList.toggle('active', mode === 'mix');
    $('viewLanes').classList.toggle('active', mode === 'lanes');
    spectro.setMode(mode);
    roll.setMode(mode);
  }

  function showError(msg) { const e = $('error'); e.textContent = msg; e.hidden = false; }
  function hideError() { $('error').hidden = true; }

  // ---------- wiring ----------
  function init() {
    buildChannels();
    const vizOpts = { voices: CH, colors: COLORS, laneHeight: 28 };
    spectro = new Spectrogram($('vizAxis'), $('vizCanvas'), $('vizOverlay'), Object.assign({ sampleRate: SAMPLE_RATE }, vizOpts));
    roll = new PianoRoll($('rollAxis'), $('rollCanvas'), $('rollOverlay'), $('rollTip'), Object.assign({ frameSec: FRAME_SEC, percRow: 2, legend: $('rollLegend') }, vizOpts));
    spectro.fitHeight = roll.fitHeight = fitHeight;
    roll.layout(); spectro.layout();
    const setGroup = (g) => {
      $('groupCh').classList.toggle('active', g === 'channel');
      $('groupInst').classList.toggle('active', g === 'sample');
      $('groupGrp').classList.toggle('active', g === 'inst');
      if (cycle.current) stopCycle(true);
      if (g !== 'channel') inst.setMode(g);
      roll.setGroup(g);
      setInstMode(g !== 'channel');
    };
    $('groupCh').addEventListener('click', () => setGroup('channel'));
    $('groupInst').addEventListener('click', () => setGroup('sample'));
    $('groupGrp').addEventListener('click', () => setGroup('inst'));
    inst = new window.InstPanel($('instruments'), () => setMuteFromEnabled(), { ...mergeHooks, barAfter: $('quietOff') });
    setGroup('inst'); // the PSF page starts in 楽器ごと
    updateUnitLabels();
    roll.onSeek = (sec) => { if (state.emu) seekTo(Math.min(Math.max(0, sec), songDuration())); };
    $('repeatMode').addEventListener('change', onCycleSettingsChanged);
    $('cycleMode').addEventListener('change', onCycleSettingsChanged);
    $('cyclePattern').addEventListener('change', onCycleSettingsChanged);
    $('tabRoll').addEventListener('click', () => setTab('roll'));
    $('tabFft').addEventListener('click', () => setTab('fft'));
    $('viewMix').addEventListener('click', () => setView('mix'));
    $('viewLanes').addEventListener('click', () => setView('lanes'));
    $('fftSize').addEventListener('change', (e) => {
      spectro.setFFTSize(parseInt(e.target.value, 10));
      spectro.reset();
    });
    applyMute();
    updateTransport();
    setControlsEnabled(false);

    $('file').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('forget').addEventListener('click', async () => {
      if (!confirm(t('このブラウザに覚えたファイルを消しますか？（いまのプレイリストはこのまま残ります）'))) return;
      await window.FileStore.clear('psf');
      showSaved(0);
    });
    window.I18N.onChange(() => showSaved(+$('forget').dataset.n || 0));
    restoreSaved();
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
    $('allOn').addEventListener('click', () => (state.instMode ? inst.setAll(true) : setAll(true)));
    $('prevCh').addEventListener('click', () => (state.instMode ? inst.step(-1) : stepSolo(-1)));
    $('nextCh').addEventListener('click', () => (state.instMode ? inst.step(1) : stepSolo(1)));
    $('allOff').addEventListener('click', () => (state.instMode ? inst.setAll(false) : setAll(false)));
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
        const target = barSec(playPos() / SAMPLE_RATE) + d;
        seekTo(Math.min(Math.max(0, target), songDuration()));
        e.preventDefault();
      }
    });

    const feedback = () => { $('feedbackLink').href = 'https://docs.google.com/forms/d/e/1FAIpQLSc7MyyJaD1YJLHzS2oYbVgQaono_sFIBUAHIID68HomW41pHQ/viewform?usp=pp_url&entry.1060293604=' + encodeURIComponent(location.href); };
    const spcLink = () => { $('toSpc').href = 'index.html' + (window.I18N.lang === 'en' ? '?lang=en' : ''); };
    feedback();
    spcLink();
    window.I18N.onChange(() => {
      feedback();
      spcLink();
      channelEls.forEach((c) => {
        c.el.querySelector('.soloBtn').title = t('ソロ');
        c.el.querySelector('.chVol').title = t('音量（ダブルクリックで 100% に戻す）');
      });
      if (state.index < 0) $('title').textContent = t('ファイル未選択');
      updateAnalysisUI();
      roll.renderKey = '';
      inst.relabel();
      updateUnitLabels();
    });
    if (state.index < 0) $('title').textContent = t('ファイル未選択');
    requestAnimationFrame(frame);
  }

  init();
})();
