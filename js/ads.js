// Ads (admax). Loads only the tags that fit this screen, one after another, after the player is ready.
// Add #adm_test_mode to the URL while testing.
(function () {
  'use strict';
  const TAG = 'https://adm.shinobi.jp/s/';
  const phone = /iPhone|iPod|Android.*Mobile/i.test(navigator.userAgent); // admax serves the phone tags by user agent
  const fits = (q) => window.matchMedia(q).matches;
  const top = document.getElementById('adTop'), mid = document.getElementById('adMid');

  const list = phone ? [
    { id: 'eb74200ad045b8383bf7ca489f5f86b5', box: top },            // 320x50
    { id: '613d4bee3e17d5fdad8be6a71b1e8cc6', box: mid },            // 300x250
    { id: 'e6d63a33c0a730ad6780ff9b911f3318', box: document.body },  // overlay 320x50
  ] : [
    fits('(min-width: 776px)') && { id: 'feac83d7b35d90ac4e7f79f614f0c14a', box: top }, // 728x90
    { id: 'b3b3c1901d9ba8ff147c6cee102db4a9', box: mid },            // 300x250
    // fixed on the right, 160x600: only where the margin beside the page has room for it
    fits('(min-width: 1600px) and (min-height: 680px)') && { id: 'ebea2981d911ccd239dfa82471b4eddb', box: document.body, side: true },
  ].filter(Boolean);

  if (phone) document.documentElement.classList.add('adPhone'); // room for the overlay below the footer

  // The fixed ad moves the whole page into a wrapper unless one exists, which would blank the ads already shown.
  // It sits in the empty margin here, so an empty wrapper is enough and the page stays where it is.
  if (list.some((x) => x.side)) {
    const w = document.createElement('div');
    w.setAttribute('data-admax-sticky-wrapper', '');
    w.appendChild(document.createElement('div'));
    document.body.appendChild(w);
  }

  function run(src, box) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = reject;
      box.appendChild(s);
    });
  }

  // The tags use document.write, which does nothing once the page has loaded: put what they write into the box instead
  async function load({ id, box }) {
    let html = '';
    const write = document.write;
    document.write = (...a) => { html += a.join(''); };
    try {
      await run(TAG + id, box);
      const tpl = document.createElement('template');
      tpl.innerHTML = html;
      const scripts = [...tpl.content.querySelectorAll('script[src]')].map((s) => { s.remove(); return s.src; });
      box.appendChild(tpl.content);
      for (const src of scripts) await run(src, box);
    } catch (e) {
      if (box !== document.body) box.hidden = true; // blocked or unreachable: leave no gap
    } finally {
      document.write = write;
    }
  }

  (async () => { for (const x of list) await load(x); })();
})();
