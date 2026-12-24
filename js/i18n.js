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
    '覚えたファイルを消す（{n} 曲）': 'Forget saved files ({n} songs)',
    'ドロップしたファイルはこのブラウザの中だけに保存され、次に開いたときプレイリストに戻ります': 'Dropped files are saved only inside this browser and come back to the playlist next time',
    'このブラウザに覚えたファイルを消しますか？（いまのプレイリストはこのまま残ります）': 'Forget the files saved in this browser? (The current playlist stays as it is.)',
    'このブラウザに覚えたファイルと分離結果を消しますか？（いまのプレイリストはこのまま残ります）': 'Forget the files and separation results saved in this browser? (The current playlist stays as it is.)',
    'ドロップしたファイルと分離結果はこのブラウザの中だけに保存され、次に開いたときプレイリストに戻ります': 'Dropped files and separation results are saved only inside this browser and come back next time',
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
    // about / FAQ sections
    'SPC Channel Player について': 'About SPC Channel Player',
    'スーパーファミコン（SNES）の音楽ファイル「SPC」をブラウザだけで再生し、8 つの音源チャンネルを 1 つずつ ON/OFF して聴ける Web プレイヤーです。インストールは不要で、ファイルはサーバーに送られずブラウザの中だけで処理されます。': 'A web player that plays Super Nintendo (SNES) music files ("SPC") right in the browser and lets you switch each of the 8 sound channels ON or OFF. Nothing to install: files are processed only inside your browser and never sent to a server.',
    '使い方': 'How to use',
    'SPC ファイルをこのページにドラッグ＆ドロップするか、「ファイルを選択」で選びます（複数まとめて選ぶとプレイリストになります）。': 'Drag and drop SPC files onto this page, or pick them with "Choose files" (several files make a playlist).',
    '▶ で再生します。チャンネルのカードをクリックすると ON/OFF、S ボタンでそのチャンネルだけを鳴らします。': 'Press ▶ to play. Click a channel card to switch it ON/OFF, or press S to hear only that channel.',
    'ピアノロールで各チャンネルの音の動きを見られます。クリックするとその位置へ移動します。': 'The piano roll shows what each channel plays; click it to jump to that point.',
    '主な機能': 'Features',
    'チャンネルごとの ON/OFF・ソロ・音量（0〜400%）、OFF のチャンネルを小さく鳴らすモード': 'Per-channel ON/OFF, solo and volume (0–400%), and a mode that keeps OFF channels quietly audible',
    '曲のループ位置を自動で見つけ、ゲームと同じようにループ再生': 'Finds the loop point automatically and loops like the game does',
    'ピアノロールと FFT（周波数）表示。チャンネルごと・音色ごと・楽器ごとに色分け': 'Piano roll and FFT (frequency) views, colored by channel, sample or instrument',
    '音色（波形データ）ごと、似た音色をまとめた楽器ごとの ON/OFF': 'ON/OFF by sample (waveform data) or by instrument (similar samples grouped)',
    'ループのたびにチャンネルや楽器の組み合わせを順番・ランダムに切り替え': 'Switches the channel or instrument combination in order or at random on every loop',
    '日本語・英語の切り替え（URL に ?lang=en を付けると英語で開きます）': 'Japanese and English (add ?lang=en to the URL to open in English)',
    'よくある質問': 'FAQ',
    'SPC ファイルとは？': 'What is an SPC file?',
    'スーパーファミコンの音源部（SPC700 と S-DSP）のメモリをまるごと保存したファイルです。ゲームの曲が 1 曲ずつ入っていて、音源をエミュレートすると再生できます。': 'A snapshot of the memory of the Super Nintendo sound unit (SPC700 and S-DSP). Each file holds one song from a game and plays by emulating the sound hardware.',
    'SPC ファイルはどこで手に入りますか？': 'Where can I get SPC files?',
    'ファイルを選ぶボタンの下の「SPC の入手先」にあるサイトで、ゲームごとにまとめて配布されています。': 'The sites listed under "Get SPC files" (below the file button) offer them, grouped by game.',
    'ファイルはアップロードされますか？': 'Are my files uploaded?',
    'いいえ。読み込みも演奏の計算もすべてブラウザの中で行い、外部には送りません。開いたファイルは次回のためにこのブラウザの中にだけ保存され、「覚えたファイルを消す」で消せます。': 'No. Loading and playback all happen inside your browser; nothing is sent anywhere. Opened files are saved only inside this browser for next time; "Forget saved files" removes them.',
    'PlayStation の曲も再生できますか？': 'Can it play PlayStation music?',
    '右上の「PSF 版」から、PlayStation の PSF ファイル用のページを開けます。': 'Yes: "PSF version" at the top right opens the page for PlayStation PSF files.',
    'PSF Channel Player について': 'About PSF Channel Player',
    'PlayStation の音楽ファイル「PSF」をブラウザだけで再生し、24 の音源チャンネルを 1 つずつ ON/OFF して聴ける Web プレイヤーです。PlayStation の CPU と音源（SPU）を JavaScript でエミュレートしています。ファイルはサーバーに送られず、ブラウザの中だけで処理されます。': 'A web player that plays PlayStation music files ("PSF") right in the browser and lets you switch each of the 24 sound channels ON or OFF. It emulates the PlayStation CPU and sound chip (SPU) in JavaScript. Files are processed only inside your browser and never sent to a server.',
    '.psf / .minipsf ファイルを、参照している .psflib と一緒にこのページにドロップします（足りないファイルがあれば名前を表示します）。': 'Drop .psf / .minipsf files onto this page together with the .psflib they refer to (missing files are named).',
    'ピアノロールの「音色ごと」「楽器ごと」を選ぶと、楽器単位で ON/OFF できます。': 'Choose "By sample" or "By instrument" on the piano roll to switch instruments ON/OFF instead.',
    '24 チャンネルの ON/OFF・ソロ・音量、一度も鳴らないチャンネルのグレー表示': 'ON/OFF, solo and volume for 24 channels; channels that never sound are grayed out',
    '曲のループ位置の自動検出、曲の長さタグに合わせたフェードアウト': 'Automatic loop detection and fade-out at the length given in the tags',
    '似た音色を自動でまとめた「楽器ごと」の ON/OFF（手でまとめ直すこともできます）': 'ON/OFF "By instrument", with similar samples grouped automatically (you can also merge them by hand)',
    'PSF ファイルとは？': 'What is a PSF file?',
    'PlayStation のゲームから音楽を鳴らす部分だけを取り出したファイルです。演奏プログラムと音のデータが入っていて、本体をエミュレートすると再生できます。': 'A file holding only the music-playing part of a PlayStation game: the sound driver and its data. It plays by emulating the console.',
    '.psflib とは？': 'What is a .psflib?',
    '同じゲームの曲どうしで共通する演奏プログラムや音色をまとめたファイルです。.minipsf はこれを参照するので、同じフォルダの .psflib も一緒に読み込んでください。': 'A file with the sound driver and samples shared by the songs of a game. .minipsf files refer to it, so load the .psflib from the same folder as well.',
    '鳴らない曲があります': 'Some songs do not play',
    'ゲームによっては必要な機能が足りず鳴らないことがあります。曲名を匿名フォームなどで教えてもらえると助かります。': 'Some games need features that are still missing. Letting us know the song through the anonymous form helps.',
    '音色': 'Samples',
    '楽器ごと': 'By instrument',
    'まとめる…': 'Merge…',
    '音色の差し替え': 'Swap samples',
    '聞かせたい音だけを切り出して、mp3 ファイルに保存': 'Cut out just the sound you want to share and save it as an mp3 file',
    'mp3書き出し': 'Export mp3',
    'mp3 の書き出しに使っているもの：': 'mp3 export uses',
    'mp3 に変換しています… {pct}%': 'Converting to mp3… {pct}%',
    'mp3 に変換できませんでした。通信を確かめて、もう一度押してください': 'Could not convert to mp3. Check the connection and try again',
    'いま聞いた直前の 30 秒を、いまの鳴り方（ソロや「OFF を小さく鳴らす」）のまま mp3 ファイルにします': 'Makes an mp3 file of the last 30 seconds you heard, just as it sounds now (solo, "Play OFF quietly")',
    '開始を 1 秒早く': 'Start 1 s earlier',
    '開始を 1 秒遅く': 'Start 1 s later',
    '終了を 1 秒早く': 'End 1 s earlier',
    '終了を 1 秒遅く': 'End 1 s later',
    'ドラッグで開始を動かす': 'Drag to move the start',
    'ドラッグで終了を動かす': 'Drag to move the end',
    '書き出しをやめる': 'Close',
    'mp3を保存': 'Save mp3',
    '{sec} 秒': '{sec} s',
    '（ループをまたぐ）': ' (across the loop)',
    '▶ 試聴': '▶ Listen',
    '■ 止める': '■ Stop',
    '音を作っています… {pct}%': 'Making the sound… {pct}%',
    '保存しました：{name}': 'Saved: {name}',
    'いまは全部の音が ON です。聞かせたい音を S（ソロ）で選んでください': 'Every sound is ON. Choose the one to share with S (solo)',
    '聞かせる音：{sound}': 'Sound: {sound}',
    '（ほかは小さく）': ' (the rest quiet)',
    '別の SPC の音色に差し替えて鳴らす（β）': 'Play with samples swapped in from other SPC files (beta)',
    '別の SPC の音色で鳴らします': 'Play a sample from another SPC instead',
    'この曲の音色': 'Sample in this song',
    '曲': 'Song',
    'その曲の音色': 'its sample',
    '音程': 'Pitch',
    '半音': 'semitones',
    '差し替える': 'Swap',
    '元の音色を試聴': 'Listen to the original sample',
    '差し替える音色を試聴（音程・音量を合わせた音）': 'Listen to the new sample (with pitch and volume matched)',
    'プレイリストに別の SPC を入れると、その曲の音色を持ってこられます（同じ曲の別の音色も選べます）。': 'Add another SPC to the playlist to borrow its samples (other samples of this song can be picked too).',
    '音の高さは自動で合わせます（ずれたら「音程」で直してください）。音の長さや消え方は元の曲の設定のままです。差し替えはこの曲用にブラウザに保存されます。': 'The pitch is matched automatically (fix it with "Pitch" if it is off). How long notes last and fade stays as the original song sets it. Swaps are saved in this browser for this song.',
    '音程なし': 'unpitched',
    '{a} ← {song} の {b}': '{a} ← {b} of {song}',
    'この曲': 'this song',
    '（この曲）': '(this song)',
    '（{semi} 半音、音量 {vol}%）': ' ({semi} semitones, volume {vol}%)',
    '※この曲がプレイリストにないので鳴りません': '* not playing: that song is not in the playlist',
    '調整': 'Adjust',
    '元に戻す': 'Undo',
    '曲の解析中です。少し待ってから開き直してください': 'Still analysing the song. Wait a moment and open this again',
    '音色を探しています…': 'Finding samples…',
    '音色が見つかりません': 'No samples found',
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
    'OFF のチャンネルを消さずに、10% の音量で鳴らします': 'Play OFF channels at 10% volume instead of silencing them',
    '電源マークで ON/OFF ・ S でソロ ・ バーの白い線を上下に動かして音量（0〜400%、ダブルクリックで 100%）・ キーボード: 1〜8 で切替、Shift+1〜8 でソロ、0 で全て ON、Space で再生/一時停止、← → で 5 秒シーク':
      'power button for ON/OFF · S for solo · drag the white line on the bar for volume (0–400%, double-click for 100%) · Keys: 1–8 toggle, Shift+1–8 solo, 0 all ON, Space play/pause, ← → seek 5 s',
    'プレイリスト': 'Playlist',

    // psf.html
    'SPC 版へ': 'SPC version',
    'PSF 版': 'PSF version',
    'ほかの作品': 'Other works',
    'PlayStation の PSF ファイルをチャンネル別に ON/OFF して再生': 'Play PlayStation PSF files with each channel switched ON/OFF',
    'PSF ファイルを .psflib と一緒にここにドロップ': 'Drop PSF files here together with their .psflib',
    'PSF の入手先：': 'Get PSF files:',
    '電源マークで ON/OFF ・ S でソロ ・ バーの白い線を上下に動かして音量（0〜400%、ダブルクリックで 100%）・ Space で再生/一時停止、← → で 5 秒シーク':
      'power button for ON/OFF · S for solo · drag the white line on the bar for volume (0–400%, double-click for 100%) · Space play/pause, ← → seek 5 s',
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

    // mp3.html (Stem Player)
    '音源分離（β）': 'Stem separation (beta)',
    'MP3 をブラウザの中で AI 音源分離して、パートごとに ON/OFF して再生（試験版）': 'Split MP3s into parts with AI right in your browser, and play each part ON/OFF (beta)',
    '分離モデル': 'Separation model',
    '曲の終わり': 'At the end of a song',
    '次の曲へ（最後の次は最初）': 'Next song (wrap to the first)',
    '同じ曲をくり返す': 'Repeat the song',
    '次の曲へ（最後の曲で停止）': 'Next song (stop after the last)',
    '分離を中止': 'Stop separating',
    'このモデルで分離する': 'Separate with this model',
    'MP3 などの音声ファイルをここにドロップ': 'Drop MP3 or other audio files here',
    'パート': 'Parts',
    'OFF のパートを消さずに、10% の音量で鳴らします': 'Play OFF parts at 10% volume instead of muting them',
    '電源マークで ON/OFF ・ S でソロ ・ バーの白い線を上下に動かして音量（0〜400%、ダブルクリックで 100%）・ ⤓ でそのパートを WAV で保存 ・ 波形をクリックでシーク ・ Space で再生/一時停止、← → で 5 秒シーク':
      'Power icon: ON/OFF · S: solo · drag the white line on the bar for volume (0–400%, double-click for 100%) · ⤓: save that part as WAV · click the waveform to seek · Space: play/pause, ← →: seek 5 s',
    'Stem Player について': 'About Stem Player',
    'MP3 などの曲を、AI の音源分離モデルでボーカル・ドラム・ベースなどのパートに分けて、パートごとに ON/OFF して聴ける Web プレイヤーです（試験版）。分離の計算はすべてこのブラウザの中（WebGPU、なければ CPU）で行い、曲のファイルは外部に送りません。':
      'A web player (beta) that splits songs such as MP3s into parts like vocals, drums and bass with an AI source-separation model, so you can switch each part ON or OFF. All of the separation runs inside this browser (on WebGPU, or the CPU without it); your songs are never sent anywhere.',
    '曲のファイルをこのページにドロップします。すぐに原曲のまま再生できます。': 'Drop song files onto this page. You can play the original right away.',
    '選んだモデルで分離が始まります。初めて使うモデルは最初にダウンロードします（60〜90 MB。次からはブラウザに保存したものを使います）。': 'Separation starts with the chosen model. A model is downloaded the first time you use it (60–90 MB; after that the copy saved in your browser is used).',
    '分離が終わるとパートのカードが出ます。クリックで ON/OFF、S でそのパートだけを鳴らします。': 'When it finishes, a card appears for each part. Click to switch it ON/OFF; S plays that part alone.',
    '分離にはどれくらいかかりますか？': 'How long does separation take?',
    'パソコンと曲の長さしだいです。WebGPU が使えるブラウザ（Chrome や Edge など）なら 4 分の曲で 1〜数分ほど、CPU だけだとその何倍もかかります。分離しているあいだも原曲は再生できます。':
      'It depends on your computer and the song length. In a browser with WebGPU (such as Chrome or Edge) a 4-minute song takes about one to a few minutes; on the CPU alone it takes several times longer. You can play the original while it works.',
    'いいえ。曲の読み込みも分離もすべてブラウザの中で行い、外部には送りません。ネットワークを使うのは、モデルと計算用のプログラム（ONNX Runtime）を最初にダウンロードするときだけです。開いたファイルと分離結果は次回のためにこのブラウザの中にだけ保存され、「覚えたファイルを消す」で消せます。':
      'No. Loading and separation all happen inside your browser; nothing is sent anywhere. The network is used only to download the models and the runtime (ONNX Runtime) the first time. Opened files and separation results are saved only inside this browser for next time; "Forget saved files" removes them.',
    'どんなファイルが使えますか？': 'Which files can I use?',
    'MP3 のほか、ブラウザが再生できる形式（WAV、M4A、OGG、FLAC など）が使えます。': 'MP3, and any format your browser can play (WAV, M4A, OGG, FLAC and so on).',
    '原曲': 'Original',
    'ボーカル': 'Vocals',
    'ドラム': 'Drums',
    'ベース': 'Bass',
    'ギター': 'Guitar',
    'ピアノ': 'Piano',
    'その他': 'Other',
    '伴奏': 'Instrumental',
    'WAV で保存': 'Save as WAV',
    '分離済み（{backend}、{sec} 秒）': 'Separated ({backend}, {sec} s)',
    '分離済み（ブラウザに保存した結果）': 'Separated (result saved in this browser)',
    'パートの切り替え': 'Part shuffle',
    '曲が終わるたびに、パートの ON/OFF パターンを切り替えてもう一度再生します（一巡したら「曲の終わり」の設定どおりに進みます）': 'Each time the song ends, play it again with the next ON/OFF pattern of the parts (after a full round, it goes on as \"At the end of a song\" says)',
    'パートのパターン': 'Part pattern',
    '1 パートごと': 'One part at a time',
    'パートの全組み合わせ': 'Every part combination',
    '1 回目は全パート、曲が終わるたびに切り替えます': 'all parts the first time, then a new pattern each time the song ends',
    '準備中…': 'Getting ready…',
    'モデルをダウンロード中 {a} / {b} MB': 'Downloading the model {a} / {b} MB',
    'モデルを準備中…': 'Loading the model…',
    '分離中 {pct}%（{backend}）': 'Separating {pct}% ({backend})',
    '分離できませんでした：{msg}': 'Could not separate: {msg}',
    'ほかの曲の分離（{pct}%）が終わったら、この曲を分離します': 'This song is next, once another song finishes separating ({pct}%)',
    'このブラウザは WebGPU に未対応': 'this browser has no WebGPU',
    'WebGPU で使える GPU が見つかりません': 'no GPU available to WebGPU',
    '裏の計算（Worker）にだけ GPU が渡されません。ブラウザを完全に再起動してみてください': 'the page gets a GPU but the background worker does not; try fully restarting the browser',
    'このブラウザは裏の計算（Worker）で WebGPU を使えません': 'this browser has no WebGPU in workers',
    'WebGPU でエラー：{msg}': 'WebGPU error: {msg}',
    'まだ分離していません（原曲を再生します）': 'Not separated yet (the original plays)',
    '読み込み中…': 'Loading…',
    'この形式は再生できません': 'this format cannot be played',
    'HTDemucs（4 パート）': 'HTDemucs (4 parts)',
    'MDX-Net Kim Vocal 2（2 パート）': 'MDX-Net Kim Vocal 2 (2 parts)',
    'MDX-Net Voc FT（2 パート）': 'MDX-Net Voc FT (2 parts)',
    'MDX-Net Inst HQ 4（2 パート）': 'MDX-Net Inst HQ 4 (2 parts)',
    'ボーカル・ドラム・ベース・その他': 'vocals, drums, bass, other',
    'ボーカルと伴奏': 'vocals and instrumental',
    '伴奏を重視': 'best for the instrumental',
    'MP3 の曲も分けられますか？': 'Can it split MP3 songs too?',
    '右上の「音源分離（β）」から、MP3 などの曲を AI でボーカル・ドラムなどに分けて再生するページを開けます。': 'Yes: "Stem separation (beta)" at the top right opens a page that splits songs such as MP3s into vocals, drums and so on with AI.',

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
    document.querySelectorAll('a[data-page]').forEach((a) => {
      a.href = a.dataset.page + (lang === 'en' ? '?lang=en' : '');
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
