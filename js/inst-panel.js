// Instrument ON/OFF panel (used while the piano roll is set to "音色ごと").
// One card per instrument (sample source) with ON/OFF, solo, volume and a level meter.
// The page turns the state into a Map src -> gain for the emulator.
(function (global) {
  'use strict';
  const tr = (k, v) => (global.I18N ? global.I18N.t(k, v) : k);
  const srcLabel = (src) => src.toString(16).toUpperCase().padStart(2, '0');

  class InstPanel {
    // box: container element. onChange(): called whenever ON/OFF or volume changes.
    constructor(box, onChange) {
      this.box = box;
      this.onChange = onChange;
      this.reset();
    }

    reset() {
      this.list = [];        // sounding instruments, in the piano roll's order (same colors)
      this.silent = [];      // instruments that never sound (after the scan)
      this.on = new Map();   // src -> bool
      this.vol = new Map();  // src -> %
      this.cards = new Map();
      this.sig = '';
      this.box.innerHTML = '';
      this.sync(null);
    }

    // Rebuild the cards when the instrument list changes (cheap when nothing changed)
    sync(data) {
      const list = data ? data.instruments() : [];
      const silent = data && data.complete
        ? [...new Set([...Object.keys(data.base).map(Number), ...data.srcStats.keys()])].filter((s) => !list.includes(s)).sort((a, b) => a - b)
        : [];
      const sig = list.join(',') + '|' + silent.join(',') + '|' + (global.I18N && global.I18N.lang);
      if (sig === this.sig) return;
      this.sig = sig;
      this.list = list;
      this.silent = silent;
      const { instColor } = global.SPCRoll;
      this.box.innerHTML = '';
      if (!list.length) {
        const p = document.createElement('p');
        p.className = 'hint instEmpty';
        p.textContent = tr('音色を集計中…');
        this.box.appendChild(p);
      }
      [...list, ...silent].forEach((src, i) => {
        let c = this.cards.get(src);
        if (!c) c = this.makeCard(src);
        const isSilent = i >= list.length;
        c.el.style.setProperty('--ch-color', isSilent ? '#8c90a0' : instColor(i));
        c.el.classList.toggle('unused', isSilent);
        c.el.title = isSilent ? tr('この曲では一度も鳴りません') : '';
        this.box.appendChild(c.el);
      });
      this.updateUI();
    }

    makeCard(src) {
      if (!this.on.has(src)) { this.on.set(src, true); this.vol.set(src, 100); }
      const el = document.createElement('div');
      el.className = 'ch inst on';
      el.innerHTML =
        `<button class="soloBtn" title="${tr('ソロ')}">S</button>` +
        `<div class="num">${srcLabel(src)}</div>` +
        `<div class="meter"><i></i></div>` +
        `<button class="toggle">ON</button>` +
        `<input class="chVol" type="range" min="0" max="200" step="5" value="100" title="${tr('音量（ダブルクリックで 100% に戻す）')}">` +
        `<div class="chVolVal">100%</div>`;
      el.querySelector('.toggle').addEventListener('click', () => this.toggle(src));
      el.querySelector('.meter').addEventListener('click', () => this.toggle(src));
      el.querySelector('.soloBtn').addEventListener('click', () => this.solo(src));
      const vol = el.querySelector('.chVol'), volVal = el.querySelector('.chVolVal');
      const setVol = (v) => { this.vol.set(src, v); vol.value = v; volVal.textContent = v + '%'; this.onChange(); };
      vol.addEventListener('input', () => setVol(Number(vol.value)));
      vol.addEventListener('dblclick', () => setVol(100));
      vol.addEventListener('keydown', (e) => { if (e.key.startsWith('Arrow')) e.stopPropagation(); });
      const c = { el, bar: el.querySelector('.meter i'), btn: el.querySelector('.toggle'), shown: 0 };
      this.cards.set(src, c);
      return c;
    }

    all() { return [...this.list, ...this.silent]; }

    label(src) { return srcLabel(src); }

    // Set ON/OFF from a bit mask over the first n sounding instruments (the rest stay ON); no callbacks
    setMask(mask, n) {
      this.list.forEach((src, i) => this.on.set(src, i >= n || !!(mask & (1 << i))));
    }

    toggle(src) { this.on.set(src, !this.on.get(src)); this.changed(); }

    solo(src) {
      const srcs = this.list.length ? this.list : this.all();
      const onlyThis = srcs.every((s) => this.on.get(s) === (s === src));
      for (const s of this.all()) this.on.set(s, onlyThis || s === src);
      this.changed();
    }

    setAll(v) { for (const s of this.all()) this.on.set(s, v); this.changed(); }

    // Solo the previous / next sounding instrument (wraps around)
    step(dir) {
      const list = this.list;
      if (!list.length) return;
      const onList = list.filter((s) => this.on.get(s));
      const cur = onList.length === 1 ? list.indexOf(onList[0]) : (dir > 0 ? -1 : list.length);
      const i = (((cur + dir) % list.length) + list.length) % list.length;
      for (const s of this.all()) this.on.set(s, s === list[i]);
      this.changed();
    }

    changed() { this.updateUI(); this.onChange(); }

    updateUI() {
      const onCount = this.list.filter((s) => this.on.get(s)).length;
      for (const [src, c] of this.cards) {
        const on = this.on.get(src);
        c.el.classList.toggle('on', on);
        c.el.classList.toggle('solo', on && onCount === 1 && this.list.includes(src));
        c.btn.textContent = on ? 'ON' : 'OFF';
      }
    }

    isOn(src) { return this.on.has(src) ? this.on.get(src) : true; }
    // Key that changes whenever ON/OFF changes (for redrawing the piano roll)
    onKey() { return this.all().map((s) => (this.on.get(s) ? 1 : 0)).join(''); }

    // Map src -> gain for the emulator; instruments not listed keep gain 1
    gains(quietOff, quietGain) {
      const m = new Map();
      for (const [src, on] of this.on) {
        const g = (this.vol.get(src) ?? 100) / 100;
        m.set(src, on ? g : quietOff ? g * quietGain : 0);
      }
      return m;
    }

    // levels: Map src -> 0..1 for this animation frame
    meter(levels) {
      for (const [src, c] of this.cards) {
        c.shown = Math.max(levels.get(src) || 0, c.shown * 0.85);
        c.bar.style.height = (c.shown * 100).toFixed(1) + '%';
      }
    }

    relabel() {
      for (const c of this.cards.values()) {
        c.el.querySelector('.soloBtn').title = tr('ソロ');
        c.el.querySelector('.chVol').title = tr('音量（ダブルクリックで 100% に戻す）');
      }
      this.sig = '';
    }
  }

  global.InstPanel = InstPanel;
})(window);
