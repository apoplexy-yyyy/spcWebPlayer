// UI language (ja / en). Japanese text is the key; EN maps it to English.
// The language comes from the URL (?lang=en / ?lang=ja), default Japanese.
(function () {
  'use strict';

  const EN = {
    // index.html
    'SPC ファイルをチャンネル別に ON/OFF して再生': 'Play SPC files with each channel switched ON/OFF',
    'SPC ファイルをここにドロップ': 'Drop SPC files here',
    'ファイルを選択': 'Choose files',
    'テスト曲を読み込む': 'Load test song',
    'SPC の入手先：': 'Get SPC files:',
    'トップ': 'Home',
    '共有': 'Share',
    'X でこのページを共有': 'Share this page on X',
    '匿名フォーム': 'Anonymous form',
    'SPC ファイルをチャンネル別に ON/OFF して再生できる Web プレイヤー': 'A web player that plays SPC files with each channel switched ON/OFF',
    '♪ {title} を聴いています': '♪ Listening to {title}',
    'ファイル未選択': 'No file selected',
    '前の曲': 'Previous track',
    '再生/一時停止 (Space)': 'Play/Pause (Space)',
    '最初から': 'Back to start',
    '次の曲': 'Next track',
    '音量': 'Volume',
    'ループ': 'Loop',
    '曲の終わり＝曲情報の長さ（なければ検出した 1 ループの終わり）': 'End of song = length in the song info (or the end of the first detected loop)',
    'ゲームと同じループ': 'Loop like the game',
    '冒頭からループ': 'Loop from the start',
    'ループなし（フェードして終了）': 'No loop (fade out and stop)',
    'ループするたびにチャネルの ON/OFF パターンを切り替えます': 'Switch the channel ON/OFF pattern on every loop',
    'ランダムチャネル': 'Channel shuffle',
    'オフ': 'Off',
    '順番に': 'In order',
    'ランダム': 'Random',
    'チャネルパターン': 'Patterns',
    '1 チャネルごと': 'One channel at a time',
    'チャネルの全組み合わせ': 'Every channel combination',
    'ループ開始位置': 'Loop start',
    'ピアノロール': 'Piano roll',
    'FFT（リアルタイム）': 'FFT (live)',
    '表示範囲': 'Range',
    '曲全体': 'Whole song',
    '30 秒': '30 s',
    '10 秒': '10 s',
    '重ねて表示': 'Overlay',
    '分けて表示': 'Separate lanes',
    '音色': 'Samples',
    '楽器ごと': 'By instrument',
    'まとめる…': 'Merge…',
    '楽器をいくつか選んで 1 つにまとめます（この曲用にブラウザに保存）': 'Pick some instruments and merge them into one (saved in this browser for this song)',
    '選んだ {n} 個をまとめる': 'Merge the {n} picked',
    'やめる': 'Cancel',
    'まとめたい楽器をクリックして選んでください': 'Click the instruments to merge',
    '自動のまとめ方に戻す': 'Back to automatic grouping',
    '波形が似ている音色を自動でまとめて、1 つの楽器として扱います': 'Groups samples with similar waveforms automatically and treats them as one instrument',
    '楽器': 'Instruments',
    '楽器{n}': 'Inst {n}',
    '音色：': 'Samples: ',
    '楽器（{n} 種類・音色 {m} 種類）': 'Instruments ({n}, from {m} samples)',
    '◀ 前の楽器': '◀ Prev instrument',
    '次の楽器 ▶': 'Next instrument ▶',
    '1 つ前の楽器をソロにします': 'Solo the previous instrument',
    '1 つ次の楽器をソロにします': 'Solo the next instrument',
    'ランダム楽器': 'Instrument shuffle',
    'ループするたびに楽器の ON/OFF パターンを切り替えます': 'Switch the instrument ON/OFF pattern on every loop',
    '楽器パターン': 'Patterns',
    '1 楽器ごと': 'One instrument at a time',
    '楽器の全組み合わせ': 'Every instrument combination',
    '1 周目は全楽器、次のループから切り替えます': 'All instruments on the first pass; switching starts at the next loop',
    'ランダム音色': 'Sample shuffle',
    'ループするたびに音色の ON/OFF パターンを切り替えます': 'Switch the sample ON/OFF pattern on every loop',
    '音色パターン': 'Patterns',
    '1 音色ごと': 'One sample at a time',
    '音色の全組み合わせ': 'Every sample combination',
    '1 周目は全音色、次のループから切り替えます': 'All samples on the first pass; switching starts at the next loop',
    '◀ 前の音色': '◀ Prev sample',
    '次の音色 ▶': 'Next sample ▶',
    '1 つ前の音色をソロにします': 'Solo the previous sample',
    '1 つ次の音色をソロにします': 'Solo the next sample',
    'この曲では一度も鳴りません': 'Never sounds in this song',
    '鳴らない音色：': 'Silent samples:',
    '◀ 前のチャンネル': '◀ Prev channel',
    '次のチャンネル ▶': 'Next channel ▶',
    '鳴っていないチャンネルは飛ばして、1 つ前のチャンネルをソロにします': 'Solo the previous channel (silent channels are skipped)',
    '鳴っていないチャンネルは飛ばして、1 つ次のチャンネルをソロにします': 'Solo the next channel (silent channels are skipped)',
    'チャンネルごと': 'By channel',
    '音色ごと': 'By sample',
    'ピアノロールと ON/OFF の単位：チャンネル、音色（波形データ）、楽器（似た音色をまとめたもの）': 'Unit for the piano roll and ON/OFF: channel, sample (waveform data), or instrument (similar samples grouped)',
    '音色（{n} 種類）': 'Samples ({n})',
    '音色を集計中…': 'Collecting samples…',
    '2048（時間重視）': '2048 (time detail)',
    '8192（音程重視）': '8192 (pitch detail)',
    '曲を読み込むと、各チャンネルの音程データからピアノロールを作ります（クリックでその位置へシーク）。':
      'Load a song to build a piano roll from each channel\'s pitch data (click to seek there).',
    'チャンネル': 'Channels',
    '全て ON': 'All ON',
    '全て OFF': 'All OFF',
    'OFF を小さく鳴らす': 'Play OFF quietly',
    'OFF のチャンネルを消さずに、20% の音量で鳴らします': 'Play OFF channels at 20% volume instead of silencing them',
    'クリックで ON/OFF ・ S でソロ ・ スライダーで音量（ダブルクリックで 100%）・ キーボード: 1〜8 で切替、Shift+1〜8 でソロ、0 で全て ON、Space で再生/一時停止、← → で 5 秒シーク':
      'Click to switch ON/OFF · S for solo · slider for volume (double-click for 100%) · Keys: 1–8 toggle, Shift+1–8 solo, 0 all ON, Space play/pause, ← → seek 5 s',
    'プレイリスト': 'Playlist',

    // psf.html
    'SPC 版へ': 'SPC version',
    'PSF 版（β）': 'PSF version (beta)',
    'PlayStation の PSF ファイルをチャンネル別に ON/OFF して再生（試験版）': 'Play PlayStation PSF files with each channel switched ON/OFF (beta)',
    'PSF ファイルを .psflib と一緒にここにドロップ': 'Drop PSF files here together with their .psflib',
    'PSF の入手先：': 'Get PSF files:',
    'クリックで ON/OFF ・ S でソロ ・ スライダーで音量（ダブルクリックで 100%）・ Space で再生/一時停止、← → で 5 秒シーク':
      'Click to switch ON/OFF · S for solo · slider for volume (double-click for 100%) · Space play/pause, ← → seek 5 s',
    'ランダムな組み合わせ・{n} 回目': 'random combination #{n}',
    'PSF ファイルではありません': 'Not a PSF file',
    'PlayStation 用の PSF（PSF1）ではありません': 'Not a PlayStation PSF (PSF1) file',
    'ライブラリの参照が深すぎます': 'Library references are nested too deeply',
    '「{name}」が必要です。同じフォルダの {name} も一緒にドロップしてください': '"{name}" is required. Drop {name} from the same folder as well',
    '演奏プログラムが入っていません': 'The file contains no program',
    'PSF ファイル（.psf / .minipsf）が見つかりません。.psflib だけでは再生できません': 'No PSF files (.psf / .minipsf) found. A .psflib alone cannot be played',

    // app.js
    'ソロ': 'Solo',
    '音量（ダブルクリックで 100% に戻す）': 'Volume (double-click to reset to 100%)',
    'ループが検出できないため切り替えられません': 'No loop was detected, so patterns cannot switch',
    'ランダム・一巡まであと {n}': 'random, {n} left in this round',
    '1 周目は全チャネル、次のループから切り替えます': 'All channels on the first pass; switching starts at the next loop',
    '曲を解析中… {t} まで計算済み': 'Analyzing… computed up to {t}',
    'ループ: {a} → {b}（1ループ {len}）': 'Loop: {a} → {b} (one loop {len})',
    'ループなし（{t} で終了）': 'No loop (ends at {t})',
    'ループを検出できませんでした（{t} まで計算済み）': 'No loop detected (computed up to {t})',
    'シーク中… {pct}%（{a} / {b}）': 'Seeking… {pct}% ({a} / {b})',
    '.spc ファイルをドロップしてください': 'Please drop .spc files',
    'テスト曲を読み込めませんでした（ローカルサーバー経由で開いてください: node server.js）':
      'Could not load the test song (open the page through the local server: node server.js)',

    // roll.js
    '打楽器': 'Drums',
    'ノイズ': 'noise',
    '音程なし': 'no pitch',
    '音色 {src}': 'sample {src}',

    // spc.js
    'ファイルサイズが小さすぎます（SPCファイルではありません）': 'The file is too small (not an SPC file)',
    'SPCファイルのヘッダーが不正です': 'Invalid SPC file header',
  };

  const LANGS = ['ja', 'en'];
  const fromUrl = new URLSearchParams(location.search).get('lang');
  let lang = LANGS.includes(fromUrl) ? fromUrl : 'ja';
  const listeners = [];

  function t(key, vars) {
    let s = lang === 'en' && EN[key] !== undefined ? EN[key] : key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    return s;
  }

  // Translate the static page. The Japanese source text is kept in data attributes.
  function apply() {
    document.documentElement.lang = lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      if (el.dataset.i18nKey === undefined) el.dataset.i18nKey = el.textContent.trim();
      el.textContent = t(el.dataset.i18nKey);
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      if (!el.dataset.i18nTitle) el.dataset.i18nTitle = el.title;
      el.title = t(el.dataset.i18nTitle);
    });
    document.querySelectorAll('[data-lang]').forEach((b) => {
      const on = b.dataset.lang === lang;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function setLang(l) {
    if (!LANGS.includes(l) || l === lang) return;
    lang = l;
    const url = new URL(location.href);
    url.searchParams.set('lang', l);
    history.replaceState(null, '', url);
    apply();
    listeners.forEach((fn) => fn(lang));
  }

  function init() {
    apply();
    document.querySelectorAll('[data-lang]').forEach((b) => b.addEventListener('click', () => setLang(b.dataset.lang)));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.I18N = {
    t,
    get lang() { return lang; },
    setLang,
    onChange(fn) { listeners.push(fn); },
  };
})();
