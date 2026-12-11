// Instrument ON/OFF panel (used while the piano roll is set to "音色ごと" or "楽器ごと").
// One card per unit — a single instrument (sample source) or a group of similar ones —
// with ON/OFF, solo, volume and a level meter. The page turns the state into a Map src -> gain.
(function (global) {
  'use strict';
  const tr = (k, v) => (global.I18N ? global.I18N.t(k, v) : k);
  const srcLabel = (src) => src.toString(16).toUpperCase().padStart(2, '0');

  class InstPanel {
    // box: container element. onChange(): called whenever ON/OFF or volume changes.
    // hooks (for merging by hand in 'inst' mode): onMerge(srcs), onReset(), hasManual(),
    // barAfter (element the merge toolbar is placed right after)
    constructor(box, onChange, hooks = {}) {
      this.box = box;
      this.onChange = onChange;
      this.hooks = hooks;
      this.mode = 'sample';
      this.selecting = false;
      this.picked = new Set();
      this.bar = document.createElement('div');
      this.bar.className = 'instBar';
      if (hooks.barAfter) hooks.barAfter.after(this.bar);
      this.reset();
    }

    // 'sample' (one card per instrument) or 'inst' (one card per group)
    setMode(mode) {
      if (mode === this.mode) return;
      this.mode = mode;
      this.reset();
    }

    reset() {
      this.units = [];       // sounding units, in the piano roll's order (same colors)
      this.silent = [];      // instruments that never sound (after the scan; 'sample' mode only)
      this.list = [];        // unit keys of `units`
      this.byKey = new Map();
      this.srcKey = new Map(); // src -> unit key
      this.on = new Map();   // unit key -> bool
      this.vol = new Map();  // unit key -> %
      this.cards = new Map();
      this.sig = '';
      this.selecting = false;
      this.picked.clear();
      this.box.innerHTML = '';
      this.sync(null);
    }

    // Toolbar for merging instruments by hand ('inst' mode only)
    renderBar() {
      const bar = this.bar, h = this.hooks;
      bar.innerHTML = '';
      bar.hidden = this.mode !== 'inst' || !h.onMerge || this.box.hidden;
      if (bar.hidden) return;
      const btn = (text, cls, fn, title) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn small ' + cls;
        b.textContent = text;
        if (title) b.title = title;
        b.addEventListener('click', fn);
        bar.appendChild(b);
        return b;
      };
      if (this.selecting) {
        const n = this.picked.size;
        const go = btn(tr('選んだ {n} 個をまとめる', { n }), '', () => this.mergePicked());
        go.disabled = n < 2;
        btn(tr('やめる'), 'ghost', () => { this.selecting = false; this.picked.clear(); this.renderBar(); this.updateUI(); });
        const hint = document.createElement('span');
        hint.className = 'hint';
        hint.textContent = tr('まとめたい楽器をクリックして選んでください');
        bar.appendChild(hint);
      } else {
        btn(tr('まとめる…'), 'ghost', () => { this.selecting = true; this.picked.clear(); this.renderBar(); this.updateUI(); },
          tr('楽器をいくつか選んで 1 つにまとめます（この曲用にブラウザに保存）'));
        if (h.hasManual && h.hasManual()) btn(tr('自動のまとめ方に戻す'), 'ghost', () => h.onReset());
      }
    }

    pick(key) {
      if (this.picked.has(key)) this.picked.delete(key); else this.picked.add(key);
      this.renderBar();
      this.updateUI();
    }

    mergePicked() {
      const srcs = [...this.picked].flatMap((k) => (this.byKey.get(k) || { members: [] }).members);
      this.selecting = false;
      this.picked.clear();
      if (srcs.length > 1) this.hooks.onMerge(srcs);
      this.renderBar();
      this.updateUI();
    }

    // Rebuild the cards when the unit list changes (cheap when nothing changed)
    sync(data) {
      const units = data ? global.SPCRoll.unitsOf(data, this.mode) : [];
      const sounding = new Set(units.flatMap((u) => u.members));
      const silent = data && data.complete && this.mode === 'sample'
        ? [...new Set([...Object.keys(data.base).map(Number), ...data.srcStats.keys()])].filter((s) => !sounding.has(s)).sort((a, b) => a - b)
          .map((s) => ({ key: 's' + s, members: [s], label: srcLabel(s), title: '' }))
        : [];
      const sig = this.mode + '|' + units.map((u) => u.key + ':' + u.members.join('.')).join(',') + '|' + silent.map((u) => u.key).join(',') + '|' + (global.I18N && global.I18N.lang);
      if (sig === this.sig) return;
      this.sig = sig;
      this.units = units;
      this.silent = silent;
      this.list = units.map((u) => u.key);
      this.byKey = new Map([...units, ...silent].map((u) => [u.key, u]));
      this.srcKey = new Map([...units, ...silent].flatMap((u) => u.members.map((s) => [s, u.key])));
      const { instColor } = global.SPCRoll;
      this.box.innerHTML = '';
      if (!this.hooks.barAfter) this.box.appendChild(this.bar);
      this.renderBar();
      if (!units.length) {
        const p = document.createElement('p');
        p.className = 'hint instEmpty';
        p.textContent = tr('音色を集計中…');
        this.box.appendChild(p);
      }
      [...units, ...silent].forEach((u, i) => {
        let c = this.cards.get(u.key);
        if (!c) c = this.makeCard(u.key);
        // narrow cards: an instrument shows only its number (the full name is in the tooltip and the legend)
        c.num.textContent = this.mode === 'inst' ? (u.label.match(/\d+$/) || [u.label])[0] : u.label;
        const isSilent = i >= units.length;
        c.el.style.setProperty('--ch-color', isSilent ? '#8c90a0' : instColor(i));
        c.el.classList.toggle('unused', isSilent);
        c.el.title = isSilent ? tr('この曲では一度も鳴りません') : (u.title && u.title.includes(u.label) ? u.title : [u.label, u.title].filter(Boolean).join('\n'));
        this.box.appendChild(c.el);
      });
      this.updateUI();
    }

    makeCard(key) {
      if (!this.on.has(key)) { this.on.set(key, true); this.vol.set(key, 100); }
      const el = document.createElement('div');
      el.className = 'ch inst on';
      el.innerHTML =
        `<div class="num"></div>` +
        `<div class="mv"><div class="meter"><i></i></div>` +
        `<input class="chVol" type="range" min="0" max="400" step="5" value="${this.vol.get(key)}" title="${tr('音量（ダブルクリックで 100% に戻す）')}"></div>` +
        `<div class="chVolVal">${this.vol.get(key)}%</div>` +
        `<div class="btns"><button class="toggle" title="ON/OFF"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg></button><button class="soloBtn" title="${tr('ソロ')}">S</button></div>`;
      el.querySelector('.toggle').addEventListener('click', () => this.toggle(key));
      el.querySelector('.soloBtn').addEventListener('click', () => this.solo(key));
      const vol = el.querySelector('.chVol'), volVal = el.querySelector('.chVolVal');
      const setVol = (v) => { this.vol.set(key, v); vol.value = v; volVal.textContent = v + '%'; this.onChange(); };
      vol.addEventListener('input', () => setVol(Number(vol.value)));
      vol.addEventListener('dblclick', () => setVol(100));
      vol.addEventListener('keydown', (e) => { if (e.key.startsWith('Arrow')) e.stopPropagation(); });
      const c = { el, num: el.querySelector('.num'), bar: el.querySelector('.meter i'), btn: el.querySelector('.toggle'), shown: 0 };
      this.cards.set(key, c);
      return c;
    }

    allKeys() { return [...this.list, ...this.silent.map((u) => u.key)]; }

    label(key) { const u = this.byKey.get(key); return u ? u.label : ''; }

    toggle(key) { if (this.selecting) { this.pick(key); return; } this.on.set(key, !this.on.get(key)); this.changed(); }

    solo(key) {
      if (this.selecting) { this.pick(key); return; }
      const keys = this.list.length ? this.list : this.allKeys();
      const onlyThis = keys.every((k) => this.on.get(k) === (k === key));
      for (const k of this.allKeys()) this.on.set(k, onlyThis || k === key);
      this.changed();
    }

    setAll(v) { for (const k of this.allKeys()) this.on.set(k, v); this.changed(); }

    // Set ON/OFF from a bit mask over the first n units (the rest stay ON); no callbacks
    setMask(mask, n) {
      this.list.forEach((k, i) => this.on.set(k, i >= n || !!(mask & (1 << i))));
    }

    // Solo the previous / next unit (wraps around)
    step(dir) {
      const list = this.list;
      if (!list.length) return;
      const onList = list.filter((k) => this.on.get(k));
      const cur = onList.length === 1 ? list.indexOf(onList[0]) : (dir > 0 ? -1 : list.length);
      const i = (((cur + dir) % list.length) + list.length) % list.length;
      for (const k of this.allKeys()) this.on.set(k, k === list[i]);
      this.changed();
    }

    changed() { this.updateUI(); this.onChange(); }

    updateUI() {
      const onCount = this.list.filter((k) => this.on.get(k)).length;
      for (const [key, c] of this.cards) {
        const on = this.on.get(key);
        c.el.classList.toggle('on', on);
        c.el.classList.toggle('solo', on && onCount === 1 && this.list.includes(key));
        c.el.classList.toggle('picked', this.selecting && this.picked.has(key));
      }
      this.box.classList.toggle('selecting', this.selecting);
    }

    // ON/OFF of the unit an instrument belongs to (unknown instruments count as ON)
    isOn(src) { const k = this.srcKey.get(src); return k === undefined || this.on.get(k) !== false; }
    onKey() { return this.mode + this.allKeys().map((k) => (this.on.get(k) ? 1 : 0)).join(''); }

    // Map src -> gain for the emulator; instruments not listed keep gain 1
    gains(quietOff, quietGain) {
      const m = new Map();
      for (const [src, key] of this.srcKey) {
        const g = (this.vol.get(key) ?? 100) / 100;
        m.set(src, this.on.get(key) !== false ? g : quietOff ? g * quietGain : 0);
      }
      return m;
    }

    // levels: Map src -> 0..1 for this animation frame
    meter(levels) {
      const byKey = new Map();
      for (const [src, lv] of levels) {
        const k = this.srcKey.get(src);
        if (k !== undefined && lv > (byKey.get(k) || 0)) byKey.set(k, lv);
      }
      for (const [key, c] of this.cards) {
        c.shown = Math.max(byKey.get(key) || 0, c.shown * 0.85);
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
