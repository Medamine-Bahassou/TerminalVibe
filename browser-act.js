// Shared e2e act for iframe documents and Electron guests. Supports single-phase
// 'run' (resolve + scroll + perform in one round-trip), 'prepare'/'afterType'/'afterWheel'
// (for Electron native sendInputEvent dispatch), 'releaseAll', legacy 'resolve'/'perform',
// and 'follow' (batched rect measurement for cached cursor/note elements).
// Self-contained: app.js and main.js serialize actOnBrowserPage via toString(),
// so no outer references are allowed.
(function () {
  async function actOnBrowserPage(doc, act = {}) {
    const win = doc.defaultView;
    // Scene-revision observer (shared flag with browser-snapshot.js): install
    // unconditionally so EVERY phase (hitTest/resolve/perform) reports a live
    // revision, not just shadow-scan paths. childList+characterData+attributes.
    try {
      if (win && !win.__tvRevHooked) {
        win.__tvRevHooked = true;
        const ro = new win.MutationObserver(() => { win.__tvRev = (win.__tvRev || 0) + 1; });
        ro.observe(doc.documentElement || doc, { childList: true, subtree: true, characterData: true, attributes: true });
      }
    } catch { try { win.__tvRevHooked = false; } catch {} }
    // Input acknowledgement: native events reach the page on another channel than
    // injected scripts, so a script sent right after a click can run before it. The
    // host passes how many releases (pointerup/keyup) it sent since the last sync;
    // __tvSettle resolves once the page has handled them, or after a short cap when
    // they can't be seen here (cross-origin frame, page that swallows them).
    if (win && !win.__tvSettle) {
      let seen = 0, synced = 0, wake = null;
      const onUp = e => { if (e.isTrusted) { seen++; wake?.(); } };
      for (const type of ['pointerup', 'keyup']) win.addEventListener(type, onUp, { capture: true, passive: true });
      // quiet: also wait until the page is done with what the input set off, so the read after a step shows its
      // result and nobody has to guess a pause. The page's own timers are counted from just before the input
      // (watch) until it is quiet; its requests are the host's to see (browser-logs.js netIdle).
      let watching = null; // { id, timers: Map, rev, stop }
      const watch = id => {
        if (watching?.id === id) return;
        watching?.stop();
        const set = win.setTimeout, clear = win.clearTimeout, timers = new Map();
        const w = watching = { id, timers, rev: win.__tvRev, set, onTimer: null, stop() {
          if (win.setTimeout === mySet) win.setTimeout = set;
          if (win.clearTimeout === myClear) win.clearTimeout = clear;
          timers.clear(); clear.call(win, w.end);
          if (watching === w) watching = null;
        } };
        let running = null;
        const gone = t => { if (timers.delete(t)) w.onTimer?.(); };
        // A timer that sets itself again (a clock, a poll) never ends: only its first round counts.
        const mySet = function setTimeout(fn, ms, ...args) {
          if (typeof fn !== 'function' || !(Number(ms || 0) <= 1000) || running === fn) return set.call(win, fn, ms, ...args);
          const t = set.call(win, function (...a) { const was = running; running = fn; try { return fn.apply(this, a); } finally { running = was; gone(t); } }, ms, ...args);
          timers.set(t, Date.now() + Number(ms || 0));
          return t;
        };
        const myClear = function clearTimeout(t) { clear.call(win, t); gone(t); };
        win.setTimeout = mySet; win.clearTimeout = myClear;
        w.end = set.call(win, w.stop, 8000); // no read came
      };
      // Ends once nothing has happened for a moment. Seen nothing at all, a click may still be answered in a way that
      // can't be seen here (a worker, a timer function saved before): that keeps the long wait.
      const quietDown = tail => new Promise(resolve => {
        const w = watching, start = Date.now(), later = w?.set || win.setTimeout;
        const last = tail || (w ? 80 : 300);
        let timer = 0;
        const done = () => { win.clearTimeout(timer); obs.disconnect(); if (w) w.onTimer = null; resolve(); };
        const arm = ms => { win.clearTimeout(timer); timer = later.call(win, check, Math.min(ms, Math.max(0, start + 5000 - Date.now()))); };
        const check = () => {
          if (Date.now() - start >= 5000) return done();
          if (w?.timers.size) return arm(Math.max(10, Math.min(...w.timers.values()) - Date.now() + 5));
          let left = 0; // a menu sliding in, a panel fading: over in a moment, unlike a spinner
          try { for (const a of doc.getAnimations()) if (a.playState === 'running') { const ms = a.effect.getComputedTiming().endTime - a.currentTime; if (ms > 0 && ms <= 800) left = Math.max(left, ms); } } catch {}
          if (left) return arm(left + 20);
          done();
        };
        // Text-only changes don't count: a clock or a counter never stops.
        const obs = new win.MutationObserver(list => {
          if (list.some(m => m.type === 'attributes' || [...m.addedNodes, ...m.removedNodes].some(n => n.nodeType === 1))) arm(last);
        });
        obs.observe(doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'aria-expanded', 'aria-hidden', 'aria-busy', 'open'] });
        if (w) w.onTimer = () => arm(last);
        arm(tail || (w && (w.timers.size || win.__tvRev !== w.rev)) ? last : 600); // else a server answer takes a moment
      });
      win.__tvSettle = ({ quiet = false, tail = 0, ...input } = {}) => quiet ? handledInput({ ...input, sure: true }).then(() => quietDown(tail)) : handledInput(input);
      win.__tvSettle.watch = watch;
      win.__tvSettle.unwatch = () => watching?.stop();
      const handledInput = ({ ups = 0, frame = false, sure = false } = {}) => new Promise(resolve => {
        const target = synced + ups;
        let done = false;
        // Before a read, input the page hasn't had yet is waited for longer (a busy machine): anything else that moves
        // on the page would pass for the answer to it.
        let timer = setTimeout(() => { if (sure && seen < target) timer = setTimeout(finish, 560); else finish(); }, ups ? 40 : 25);
        function finish() {
          if (done) return;
          done = true; wake = null; clearTimeout(timer); synced = seen;
          resolve();
        }
        // A task later: the capture listener runs before the page's own handlers and the click event.
        const handled = () => { wake = null; if (frame) win.requestAnimationFrame(() => setTimeout(finish, 0)); else setTimeout(finish, 0); };
        wake = () => { if (seen >= target) handled(); };
        wake();
      });
      win.__tvSettle.sync = () => { synced = seen; };
    }
    if (act.phase !== 'follow') win?.__tvSettle?.sync();
    if (act.watch) win?.__tvSettle?.watch(act.watch); else if (act.watch === 0) win?.__tvSettle?.unwatch();
    const action = act.action;
    const target = act.target || {};
    const nowMs = () => (win.performance ? win.performance.now() : Date.now());
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const isMac = /mac|iphone|ipad|ipod/i.test(win.navigator?.platform || win.navigator?.userAgent || '');

    /* __tvCompileStrokeStart */
    // Twin of electron/draw-path.js compileStroke (shipped defaults only) —
    // keep in sync: scripts/test-draw-path.js asserts identical output.
    // Drag-drawing default path: RDP-simplify jitter, snap near-closures,
    // resample at even spacing, pace moves so canvas pens don't coalesce them.
    function compileStrokeTV(rawPoints) {
      const EPS = 1.5, PACE_MS = 8, MAX_POINTS = 420, CLOSE_SNAP_PX = 12;
      const dPt = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const rdpChain = (points, eps) => {
        const n = points.length;
        if (n <= 2 || !(eps > 0)) return points.slice();
        const keep = new Array(n).fill(false);
        keep[0] = keep[n - 1] = true;
        const stack = [[0, n - 1]];
        while (stack.length) {
          const [s, e] = stack.pop();
          if (e <= s + 1) continue;
          const a = points[s], b = points[e];
          const dx = b.x - a.x, dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1e-9;
          let maxD = -1, idx = -1;
          for (let i = s + 1; i < e; i++) {
            const p = points[i];
            const d = Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len;
            if (d > maxD) { maxD = d; idx = i; }
          }
          if (maxD > eps) { keep[idx] = true; stack.push([s, idx], [idx, e]); }
        }
        return points.filter((_, i) => keep[i]);
      };
      const simplify = (points, eps) => {
        const n = points.length;
        if (n <= 2 || !(eps > 0)) return points.slice();
        if (dPt(points[0], points[n - 1]) > 0.75) return rdpChain(points, eps);
        let far = 0, farD = -1;
        for (let i = 1; i < n; i++) {
          const d = dPt(points[0], points[i]);
          if (d > farD) { farD = d; far = i; }
        }
        if (far === 0) return points.slice();
        return rdpChain(points.slice(0, far + 1), eps).concat(rdpChain(points.slice(far), eps).slice(1));
      };
      const resample = (points, spacing) => {
        if (points.length < 2) return points.slice();
        const out = [points[0]];
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1], b = points[i];
          const len = dPt(a, b);
          if (len < 1e-9) continue;
          const ramp = [];
          let mid = len;
          for (let s = spacing; s < spacing * 4 && mid > s * 4; s *= 2) { ramp.push(s); mid -= s * 2; }
          const steps = Math.max(1, Math.round(mid / (spacing * 2 ** ramp.length)));
          const gaps = [...ramp, ...new Array(steps).fill(mid / steps), ...ramp.slice().reverse()];
          let at = 0;
          for (let k = 0; k < gaps.length; k++) {
            at += gaps[k];
            const t = at / len;
            out.push(k === gaps.length - 1 ? { x: b.x, y: b.y } : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
          }
        }
        return out;
      };
      const clean = [];
      for (const p of Array.isArray(rawPoints) ? rawPoints : []) {
        const x = Number(p?.x), y = Number(p?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const pt = { x, y };
        if (!clean.length || dPt(clean[clean.length - 1], pt) >= 0.75) clean.push(pt);
      }
      if (clean.length < 2) return { points: clean, durationMs: 0, snappedClosed: false };
      // Size-scaled closure snap (twin of electron/draw-path.js): tiny open
      // strokes must not fold shut just because endpoints sit ~10px apart.
      let snappedClosed = false;
      if (clean.length >= 4) {
        let rawLen = 0;
        for (let i = 1; i < clean.length; i++) rawLen += dPt(clean[i - 1], clean[i]);
        const snapPx = Math.min(CLOSE_SNAP_PX, Math.max(2, rawLen * 0.03));
        if (dPt(clean[0], clean[clean.length - 1]) <= snapPx) {
          clean[clean.length - 1] = { x: clean[0].x, y: clean[0].y };
          snappedClosed = true;
        }
      }
      const simplified = simplify(clean, EPS);
      let totalLen = 0;
      for (let i = 1; i < simplified.length; i++) totalLen += dPt(simplified[i - 1], simplified[i]);
      let spacing = Math.min(6.5, Math.max(4, totalLen / 300));
      let points = resample(simplified, spacing);
      while (points.length > MAX_POINTS) {
        spacing *= 1.25;
        points = resample(simplified, spacing);
      }
      const durationMs = Math.max(90, Math.min(4500, points.length * PACE_MS));
      return { points, durationMs, snappedClosed };
    }
    /* __tvCompileStrokeEnd */

    // Keep connected refs for follow-along and track passive scroll/resize activity
    // so the host can poll at high rate only while the viewport is moving.
    let follow = win.__tvFollow;
    if (!follow) {
      follow = win.__tvFollow = { cur: null, notes: new Map(), movingUntil: 0, hooked: false };
    }
    // Persistent synthetic pointer/keyboard state across steps (cleared on releaseAll / finish).
    let inp = win.__tvInput;
    if (!inp) {
      inp = win.__tvInput = { x: 0, y: 0, buttons: 0, keys: new Set(), mods: { ctrl: false, shift: false, alt: false, meta: false }, hoverEl: null };
    }
    const ensureFollowHooks = () => {
      if (follow.hooked) return;
      follow.hooked = true;
      const bump = () => { follow.movingUntil = nowMs() + 320; };
      win.addEventListener('scroll', bump, { capture: true, passive: true });
      doc.addEventListener('scroll', bump, { capture: true, passive: true });
      win.addEventListener('resize', bump, { passive: true });
    };

    const visible = el => {
      if (!el || !el.isConnected) return false;
      try {
        if (typeof el.checkVisibility === 'function') {
          return el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true }) && el.getClientRects().length > 0;
        }
        const style = win.getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && el.getClientRects().length > 0;
      } catch { return false; }
    };
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const labelOf = el => {
      const own = clean(el.getAttribute?.('aria-label') || el.labels?.[0]?.textContent || el.getAttribute?.('placeholder') || el.alt || el.getAttribute?.('alt') || el.title || el.textContent || '');
      if (own) return own;
      return el.type === 'password' || el.type === 'file' ? '' : clean(el.value || '');
    };
    const INTERACTIVE = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"],[role="combobox"],[role="listbox"],[role="slider"],[role="textbox"],summary,[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
    const LEAF = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="option"],[role="checkbox"],[role="radio"],[role="switch"]'; // one thing, clicked as a whole
    const SKIP_TAGS = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, SVG: 1, PATH: 1, TEMPLATE: 1, META: 1, LINK: 1, HEAD: 1 };
    const NON_TEXT_INPUTS = { password: 1, file: 1, checkbox: 1, radio: 1, hidden: 1, submit: 1, button: 1, reset: 1, image: 1 };
    const SPECIAL_VALUE_INPUTS = { range: 1, color: 1, date: 1, time: 1, 'datetime-local': 1, month: 1, week: 1 };

    const isEditable = el => {
      if (!el) return false;
      if (el.isContentEditable) return true;
      if (el.tagName === 'TEXTAREA') return true;
      if (el.tagName === 'INPUT') return !NON_TEXT_INPUTS[el.type];
      return false;
    };
    const usesDomValueSetter = el => !!(el && el.tagName === 'INPUT' && SPECIAL_VALUE_INPUTS[el.type]);
    const isDisabled = el => !!(el && (el.disabled || el.getAttribute?.('aria-disabled') === 'true'));
    const deepActiveElement = () => {
      let el = doc.activeElement;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return el;
    };
    const deepElementFromPoint = (px, py) => {
      let el = doc.elementFromPoint(px, py);
      let depth = 0;
      while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function' && depth++ < 8) {
        const inner = el.shadowRoot.elementFromPoint(px, py);
        if (!inner || inner === el) break;
        el = inner;
      }
      return el;
    };
    let _shadowRoots = null;
    const getShadowRoots = (force = false) => {
      if (!force && _shadowRoots !== null) return _shadowRoots;
      let cache = win.__tvShadowCache;
      if (!cache) {
        cache = win.__tvShadowCache = { at: 0, dirty: true, roots: [], hooked: false };
      }
      if (!cache.hooked) {
        cache.hooked = true;
        try {
          const mo = new win.MutationObserver(list => {
            for (let i = 0; i < list.length; i++) {
              if (list[i].addedNodes.length || list[i].removedNodes.length) {
                cache.dirty = true;
                win.__tvRev = (win.__tvRev || 0) + 1;
                break;
              }
            }
          });
          mo.observe(doc.documentElement || doc, { childList: true, subtree: true });
        } catch { cache.hooked = false; }
      }
      const now = nowMs();
      if (!force && !cache.dirty && now - cache.at < (cache.hooked ? 2000 : 250)) {
        const live = cache.roots.length ? cache.roots.filter(sr => sr.host?.isConnected) : cache.roots;
        _shadowRoots = live;
        return live;
      }
      const out = [];
      const scan = (root, depth) => {
        if (depth > 6 || out.length >= 200) return;
        const all = root.querySelectorAll('*');
        for (let i = 0; i < all.length && out.length < 200; i++) {
          const sr = all[i].shadowRoot;
          if (sr) { out.push(sr); scan(sr, depth + 1); }
        }
      };
      scan(doc, 0);
      cache.roots = out;
      cache.at = now;
      cache.dirty = false;
      _shadowRoots = out;
      return out;
    };
    const implicitRole = el => {
      if (!el || !el.tagName) return '';
      const explicit = el.getAttribute?.('role');
      if (explicit) return explicit.trim().toLowerCase().split(/\s+/)[0];
      const tag = el.tagName;
      if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
      if (tag === 'A' && el.hasAttribute('href')) return 'link';
      if (tag === 'TEXTAREA') return 'textbox';
      if (tag === 'SELECT') return el.multiple || el.size > 1 ? 'listbox' : 'combobox';
      if (tag === 'INPUT') {
        const t = (el.type || 'text').toLowerCase();
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        if (t === 'button' || t === 'submit' || t === 'reset' || t === 'image') return 'button';
        if (t === 'range') return 'slider';
        if (t === 'number') return 'spinbutton';
        if (t === 'search') return 'searchbox';
        if (t === 'hidden') return '';
        return 'textbox';
      }
      if (/^H[1-6]$/.test(tag)) return 'heading';
      if (tag === 'IMG') return 'img';
      if (tag === 'DIALOG') return 'dialog';
      if (tag === 'LI') return 'listitem';
      if (tag === 'OPTION') return 'option';
      if (tag === 'NAV') return 'navigation';
      if (tag === 'MAIN') return 'main';
      if (el.isContentEditable) return 'textbox';
      return '';
    };
    const readCheckedState = el => {
      if (!el) return null;
      if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) return !!el.checked;
      const role = implicitRole(el);
      if (role === 'checkbox' || role === 'radio' || role === 'switch') return el.getAttribute('aria-checked') === 'true';
      return null;
    };

    function measure(el, withMeta = true, offset = null, preRect = null) {
      const r = preRect || el.getBoundingClientRect();
      const vw = win.innerWidth || 1, vh = win.innerHeight || 1;
      const ox = offset && Number.isFinite(offset.x) ? offset.x : 0;
      const oy = offset && Number.isFinite(offset.y) ? offset.y : 0;
      const cx = r.left + r.width / 2 + ox, cy = r.top + r.height / 2 + oy;
      const out = {
        x: Math.max(0, Math.min(vw, cx)),
        y: Math.max(0, Math.min(vh, cy)),
        rawX: cx, rawY: cy,
        offscreen: r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw,
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        viewport: { w: vw, h: vh },
      };
      if (withMeta) {
        out.tag = el.tagName.toLowerCase();
        out.inputType = el.type || '';
        out.label = labelOf(el);
      }
      return out;
    }

    if (act.phase === 'follow') {
      if (act.followClear !== undefined) {
        if (act.followClear === '*') { follow.cur = null; follow.notes.clear(); }
        else follow.notes.delete(String(act.followClear));
      }
      if (act.clearCursor) follow.cur = null;
      const vw = win.innerWidth || 1, vh = win.innerHeight || 1;
      let cur = null;
      if (follow.cur) {
        if (follow.cur.isConnected) cur = measure(follow.cur, false);
        else follow.cur = null;
      }
      let notes = null;
      if (follow.notes.size) {
        notes = {};
        for (const [id, el] of follow.notes) {
          if (el && el.isConnected) notes[id] = measure(el, false);
          else follow.notes.delete(id);
        }
      }
      return { cur, notes, viewport: { w: vw, h: vh }, moving: nowMs() < follow.movingUntil, active: !!(follow.cur || follow.notes.size) };
    }

    const MOD_ALIAS = {
      ctrl: 'ctrl', control: 'ctrl', ctl: 'ctrl',
      shift: 'shift',
      alt: 'alt', option: 'alt', opt: 'alt',
      meta: 'meta', cmd: 'meta', command: 'meta', super: 'meta', win: 'meta', os: 'meta',
      mod: isMac ? 'meta' : 'ctrl', cmdorctrl: isMac ? 'meta' : 'ctrl', commandorcontrol: isMac ? 'meta' : 'ctrl',
    };
    const MOD_TO_DOM = { ctrl: ['Control', 'ControlLeft', 17], shift: ['Shift', 'ShiftLeft', 16], alt: ['Alt', 'AltLeft', 18], meta: ['Meta', 'MetaLeft', 91] };
    const BUTTON_MAP = { left: [0, 1], middle: [1, 4], right: [2, 2] };
    const getButton = raw => BUTTON_MAP[String(raw || 'left').toLowerCase()] || BUTTON_MAP.left;

    const parseMods = list => {
      const m = { ctrl: false, shift: false, alt: false, meta: false };
      if (!Array.isArray(list)) return m;
      for (const item of list) {
        const k = MOD_ALIAS[String(item || '').trim().toLowerCase()];
        if (k) m[k] = true;
      }
      return m;
    };
    const mergeMods = (a, b) => ({
      ctrl: !!(a?.ctrl || b?.ctrl),
      shift: !!(a?.shift || b?.shift),
      alt: !!(a?.alt || b?.alt),
      meta: !!(a?.meta || b?.meta),
    });
    const modInit = m => ({ ctrlKey: !!m.ctrl, shiftKey: !!m.shift, altKey: !!m.alt, metaKey: !!m.meta });

    const KEY_INFO = {
      ' ': [' ', 'Space', 32], space: [' ', 'Space', 32], spacebar: [' ', 'Space', 32],
      enter: ['Enter', 'Enter', 13], return: ['Enter', 'Enter', 13],
      escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
      tab: ['Tab', 'Tab', 9],
      backspace: ['Backspace', 'Backspace', 8], bksp: ['Backspace', 'Backspace', 8],
      delete: ['Delete', 'Delete', 46], del: ['Delete', 'Delete', 46],
      insert: ['Insert', 'Insert', 45], ins: ['Insert', 'Insert', 45],
      arrowleft: ['ArrowLeft', 'ArrowLeft', 37], left: ['ArrowLeft', 'ArrowLeft', 37],
      arrowup: ['ArrowUp', 'ArrowUp', 38], up: ['ArrowUp', 'ArrowUp', 38],
      arrowright: ['ArrowRight', 'ArrowRight', 39], right: ['ArrowRight', 'ArrowRight', 39],
      arrowdown: ['ArrowDown', 'ArrowDown', 40], down: ['ArrowDown', 'ArrowDown', 40],
      home: ['Home', 'Home', 36], end: ['End', 'End', 35],
      pageup: ['PageUp', 'PageUp', 33], pgup: ['PageUp', 'PageUp', 33],
      pagedown: ['PageDown', 'PageDown', 34], pgdn: ['PageDown', 'PageDown', 34],
      capslock: ['CapsLock', 'CapsLock', 20], numlock: ['NumLock', 'NumLock', 144],
      scrolllock: ['ScrollLock', 'ScrollLock', 145], printscreen: ['PrintScreen', 'PrintScreen', 44],
      pause: ['Pause', 'Pause', 19], contextmenu: ['ContextMenu', 'ContextMenu', 93],
      control: ['Control', 'ControlLeft', 17], ctrl: ['Control', 'ControlLeft', 17],
      shift: ['Shift', 'ShiftLeft', 16], alt: ['Alt', 'AltLeft', 18], option: ['Alt', 'AltLeft', 18],
      meta: ['Meta', 'MetaLeft', 91], cmd: ['Meta', 'MetaLeft', 91], command: ['Meta', 'MetaLeft', 91],
      plus: ['+', 'Equal', 187], minus: ['-', 'Minus', 189],
    };
    const PUNCT_CODE = {
      '-': ['Minus', 189, false], '_': ['Minus', 189, true],
      '=': ['Equal', 187, false], '+': ['Equal', 187, true],
      '[': ['BracketLeft', 219, false], '{': ['BracketLeft', 219, true],
      ']': ['BracketRight', 221, false], '}': ['BracketRight', 221, true],
      '\\': ['Backslash', 220, false], '|': ['Backslash', 220, true],
      ';': ['Semicolon', 186, false], ':': ['Semicolon', 186, true],
      "'": ['Quote', 222, false], '"': ['Quote', 222, true],
      ',': ['Comma', 188, false], '<': ['Comma', 188, true],
      '.': ['Period', 190, false], '>': ['Period', 190, true],
      '/': ['Slash', 191, false], '?': ['Slash', 191, true],
      '`': ['Backquote', 192, false], '~': ['Backquote', 192, true],
      '!': ['Digit1', 49, true], '@': ['Digit2', 50, true], '#': ['Digit3', 51, true],
      '$': ['Digit4', 52, true], '%': ['Digit5', 53, true], '^': ['Digit6', 54, true],
      '&': ['Digit7', 55, true], '*': ['Digit8', 56, true], '(': ['Digit9', 57, true], ')': ['Digit0', 48, true],
    };
    function parseKey(raw, extraMods) {
      const s = String(raw ?? '');
      const mods = parseMods(extraMods);
      if (s.endsWith('+') && s !== '+' && !s.endsWith('++')) {
        throw new Error(`Invalid trailing "+" in key "${s}" — use "${s}+" or "Plus"`);
      }
      let parts;
      if (s === '+') parts = ['+'];
      else if (s.endsWith('++')) parts = [...s.slice(0, -2).split('+').filter(Boolean), '+'];
      else if (s.includes('+')) parts = s.split('+').map(p => (p === ' ' ? ' ' : p.trim())).filter(Boolean);
      else parts = [s];
      const main = parts.pop() || '';
      const held = [];
      for (const p of parts) {
        const mk = MOD_ALIAS[p.toLowerCase()];
        if (mk) mods[mk] = true;
        else held.push(p);
      }
      if (held.length) return { ...parseKey(main, Object.keys(mods).filter(k => mods[k])), held: held.map(k => parseKey(k)) };
      const low = main.toLowerCase();
      if (KEY_INFO[low]) {
        const [key, code, keyCode] = KEY_INFO[low];
        const modKey = MOD_ALIAS[low] || null;
        if (low === 'plus') mods.shift = true;
        return { key, code, keyCode, mods, modKey, printable: key === ' ' || key === '+' || key === '-' };
      }
      const fMatch = /^f([1-9]|1\d|2[0-4])$/.exec(low);
      if (fMatch) {
        const n = Number(fMatch[1]);
        return { key: `F${n}`, code: `F${n}`, keyCode: 111 + n, mods, modKey: null, printable: false };
      }
      if (main.length === 1) {
        const cc = main.charCodeAt(0);
        // Shift+digit must report the SHIFTED glyph as key ("!" not "1") and
        // Shift+letter an uppercase key, exactly like a real keyboard — apps
        // checking e.key === "!" (e.g. Excalidraw zoom-to-fit) depend on it.
        if (cc >= 48 && cc <= 57) return { key: mods.shift ? ({ '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')' })[main] : main, code: `Digit${main}`, keyCode: cc, mods, modKey: null, printable: true };
        if (cc >= 65 && cc <= 90) { mods.shift = true; return { key: main, code: `Key${main}`, keyCode: cc, mods, modKey: null, printable: true }; }
        if (cc >= 97 && cc <= 122) return { key: mods.shift ? main.toUpperCase() : main, code: `Key${main.toUpperCase()}`, keyCode: cc - 32, mods, modKey: null, printable: true };
        if (PUNCT_CODE[main]) {
          const [code, keyCode, sh] = PUNCT_CODE[main];
          if (sh) mods.shift = true;
          return { key: main, code, keyCode, mods, modKey: null, printable: true };
        }
        return { key: main, code: '', keyCode: cc, mods, modKey: null, printable: true };
      }
      if ([...main].length === 1) return { key: main, code: '', keyCode: 0, mods, modKey: null, printable: true };
      return { key: main, code: main, keyCode: 0, mods, modKey: null, printable: false };
    }

    const screenOf = (x, y) => ({ screenX: Math.round((win.screenX || 0) + x), screenY: Math.round((win.screenY || 0) + y) });
    const mouseEv = (el, type, x, y, button = 0, buttons = 0, mods = inp.mods, detail = 0, bubbles = true, mx = 0, my = 0) => {
      if (!el) return true;
      return el.dispatchEvent(new win.MouseEvent(type, {
        bubbles, cancelable: type !== 'mouseenter' && type !== 'mouseleave',
        clientX: x, clientY: y, ...screenOf(x, y), movementX: mx, movementY: my,
        button, buttons, detail, view: win, ...modInit(mods),
      }));
    };
    const pointerEv = (el, type, x, y, button = 0, buttons = 0, mods = inp.mods, bubbles = true, mx = 0, my = 0) => {
      if (!el || typeof win.PointerEvent !== 'function') return true;
      return el.dispatchEvent(new win.PointerEvent(type, {
        bubbles, cancelable: type !== 'pointerenter' && type !== 'pointerleave' && type !== 'pointercancel',
        clientX: x, clientY: y, ...screenOf(x, y), movementX: mx, movementY: my,
        button, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true,
        width: 1, height: 1, pressure: buttons ? 0.5 : 0, view: win, ...modInit(mods),
      }));
    };
    const ancestorsOf = el => {
      const list = [];
      let cur = el;
      while (cur && cur.nodeType === 1) { list.push(cur); cur = cur.parentElement; }
      return list;
    };
    const updateHover = (nextEl, x, y, mods, buttons) => {
      const prevEl = inp.hoverEl && inp.hoverEl.isConnected ? inp.hoverEl : null;
      if (prevEl === nextEl) return;
      const prevSet = new Set(ancestorsOf(prevEl));
      const nextAnc = ancestorsOf(nextEl);
      const nextSet = new Set(nextAnc);
      if (prevEl) {
        pointerEv(prevEl, 'pointerout', x, y, 0, buttons, mods, true);
        mouseEv(prevEl, 'mouseout', x, y, 0, buttons, mods, 0, true);
        for (const node of prevSet) {
          if (!nextSet.has(node)) {
            pointerEv(node, 'pointerleave', x, y, 0, buttons, mods, false);
            mouseEv(node, 'mouseleave', x, y, 0, buttons, mods, 0, false);
          }
        }
      }
      if (nextEl) {
        pointerEv(nextEl, 'pointerover', x, y, 0, buttons, mods, true);
        mouseEv(nextEl, 'mouseover', x, y, 0, buttons, mods, 0, true);
        for (let i = nextAnc.length - 1; i >= 0; i--) {
          const node = nextAnc[i];
          if (!prevSet.has(node)) {
            pointerEv(node, 'pointerenter', x, y, 0, buttons, mods, false);
            mouseEv(node, 'mouseenter', x, y, 0, buttons, mods, 0, false);
          }
        }
      }
      inp.hoverEl = nextEl || null;
    };
    const movePointerTo = (x, y, mods, buttons, fallbackEl) => {
      const mx = Math.round(x - inp.x), my = Math.round(y - inp.y);
      inp.x = x; inp.y = y;
      const hit = deepElementFromPoint(x, y) || fallbackEl || doc.body;
      updateHover(hit, x, y, mods, buttons);
      if (hit) {
        pointerEv(hit, 'pointermove', x, y, -1, buttons, mods, true, mx, my);
        mouseEv(hit, 'mousemove', x, y, 0, buttons, mods, 0, true, mx, my);
      }
      return hit;
    };
    const keyEv = (el, type, spec, mods, repeat = false) => {
      if (!el) return true;
      return el.dispatchEvent(new win.KeyboardEvent(type, {
        key: spec.key, code: spec.code, keyCode: spec.keyCode, which: spec.keyCode,
        charCode: type === 'keypress' && spec.key.length === 1 ? spec.key.charCodeAt(0) : (type === 'keypress' && spec.key === 'Enter' ? 13 : 0),
        repeat, bubbles: true, cancelable: true, view: win, ...modInit(mods),
      }));
    };
    const state = () => ({ url: doc.location.href, title: doc.title, revision: win.__tvRev || 0 });

    if (act.phase === 'releaseAll') {
      const aim = deepElementFromPoint(inp.x, inp.y) || deepActiveElement() || doc.body;
      for (const [bNum, bMask] of [[0, 1], [1, 4], [2, 2]]) {
        if (inp.buttons & bMask) {
          inp.buttons &= ~bMask;
          pointerEv(aim, 'pointerup', inp.x, inp.y, bNum, inp.buttons, inp.mods);
          mouseEv(aim, 'mouseup', inp.x, inp.y, bNum, inp.buttons, inp.mods, 1);
        }
      }
      const keyAim = deepActiveElement() || doc.body;
      for (const k of [...inp.keys]) {
        inp.keys.delete(k);
        try { const sp = parseKey(k); keyEv(keyAim, 'keyup', sp, inp.mods); } catch {}
      }
      for (const mk of ['ctrl', 'shift', 'alt', 'meta']) {
        if (inp.mods[mk]) {
          inp.mods[mk] = false;
          const [key, code, keyCode] = MOD_TO_DOM[mk];
          keyEv(keyAim, 'keyup', { key, code, keyCode }, inp.mods);
        }
      }
      return { ok: true, ...state() };
    }

    // Lightweight hit probe (one round-trip for a whole fast-native run): for each
    // CSS point, the topmost element there. Lets the host report a hit echo and
    // detect "dispatched into nothing / outside the viewport" instead of blindly
    // claiming acted:true. Points are [ {x,y}, … ] in CSS px.
    if (act.phase === 'hitTest') {
      const vw = win.innerWidth || 1, vh = win.innerHeight || 1;
      const rawPoints = Array.isArray(act.points) ? act.points : [];
      const hits = rawPoints.map(p => {
        const x = Number(p?.x), y = Number(p?.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
        if (x < 0 || y < 0 || x >= vw || y >= vh) return null;
        const el = deepElementFromPoint(x, y);
        if (!el || el === doc.documentElement) return null;
        const tag = el.tagName?.toLowerCase() || '';
        const label = (tag === 'body' || tag === 'html' || tag === 'canvas') ? '' : tag === 'iframe' ? String(el.title || el.src || '').slice(0, 120) : labelOf(el);
        let rect = null;
        try { const r = el.getBoundingClientRect(); rect = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; } catch {}
        // Hit stack (topmost first): lets the agent see WHAT covers a canvas point
        // (e.g. a style panel) instead of discovering intercepted drags late.
        let stack = null;
        try {
          const els = typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint(x, y) : [];
          stack = els.slice(0, 4).map(n => {
            const t = n.tagName?.toLowerCase() || '';
            return { tag: t, label: (t === 'body' || t === 'html' || t === 'canvas') ? '' : labelOf(n) };
          });
          if (stack.length && stack[0].tag !== tag) stack.unshift({ tag, label });
          stack = stack.slice(0, 4);
        } catch { stack = null; }
        const occludedBy = stack && stack.length > 1 && stack[1].tag === 'canvas' ? stack[0] : undefined;
        return { tag, label, rect, ...(stack && stack.length > 1 ? { stack } : {}), ...(occludedBy ? { occludedBy } : {}) };
      });
      return { hits, viewport: { w: vw, h: vh }, ...state() };
    }

    function setNativeValue(el, next) {
      const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, next);
      else el.value = next;
    }

    function placeCaretAtEnd(el) {
      if (!el) return;
      if (el.isContentEditable) {
        const sel = win.getSelection?.(), range = doc.createRange?.();
        if (sel && range) { range.selectNodeContents(el); range.collapse(false); sel.removeAllRanges(); sel.addRange(range); }
      } else if (typeof el.setSelectionRange === 'function') {
        try { const len = String(el.value || '').length; el.setSelectionRange(len, len); } catch {}
      }
    }

    function moveFocusTab(backwards) {
      const sel = 'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),iframe,[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
      const nodes = [];
      for (const root of [doc, ...getShadowRoots()]) {
        for (const n of root.querySelectorAll(sel)) {
          if (visible(n) && n.tabIndex >= 0) nodes.push(n);
        }
      }
      if (!nodes.length) return;
      const idx = nodes.indexOf(deepActiveElement());
      const next = idx === -1 ? (backwards ? nodes.length - 1 : 0) : (idx + (backwards ? -1 : 1) + nodes.length) % nodes.length;
      nodes[next]?.focus?.();
    }

    function applyDomKeyEffect(aim, spec, mods) {
      if (!aim) return;
      const primary = isMac ? mods.meta : mods.ctrl;
      const hasShortcut = mods.ctrl || mods.alt || mods.meta;
      if (spec.key === 'Tab' && !mods.ctrl && !mods.alt && !mods.meta) {
        moveFocusTab(!!mods.shift);
        return;
      }
      if (aim.type === 'password') return;
      if (aim.isContentEditable) {
        if (primary && !mods.alt && spec.key.toLowerCase() === 'a') { doc.execCommand?.('selectAll', false, null); return; }
        if (primary && !mods.alt && !mods.shift && spec.key.toLowerCase() === 'z') { doc.execCommand?.('undo', false, null); return; }
        if (primary && !mods.alt && (spec.key.toLowerCase() === 'y' || (mods.shift && spec.key.toLowerCase() === 'z'))) { doc.execCommand?.('redo', false, null); return; }
        if (spec.key === 'Backspace' && !hasShortcut) { doc.execCommand?.('delete', false, null); return; }
        if (spec.key === 'Delete' && !hasShortcut) { doc.execCommand?.('forwardDelete', false, null); return; }
        if (spec.key === 'Enter' && !hasShortcut) { doc.execCommand?.('insertLineBreak', false, null); return; }
        if (spec.printable && !hasShortcut) { doc.execCommand?.('insertText', false, spec.key); return; }
        return;
      }
      if ((aim.tagName === 'INPUT' || aim.tagName === 'TEXTAREA') && !NON_TEXT_INPUTS[aim.type] && !SPECIAL_VALUE_INPUTS[aim.type]) {
        const val = String(aim.value || '');
        const hasSel = typeof aim.selectionStart === 'number' && typeof aim.selectionEnd === 'number';
        const s = hasSel ? aim.selectionStart : val.length;
        const e = hasSel ? aim.selectionEnd : val.length;
        if (primary && !mods.alt && spec.key.toLowerCase() === 'a') { aim.select?.(); return; }
        if (spec.key === 'Backspace' && !hasShortcut && hasSel) {
          const from = s === e ? Math.max(0, s - 1) : s;
          if (from === e) return;
          setNativeValue(aim, val.slice(0, from) + val.slice(e));
          try { aim.setSelectionRange(from, from); } catch {}
          aim.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward', data: null }));
          return;
        }
        if (spec.key === 'Delete' && !hasShortcut && hasSel) {
          const to = s === e ? Math.min(val.length, e + 1) : e;
          if (s === to) return;
          setNativeValue(aim, val.slice(0, s) + val.slice(to));
          try { aim.setSelectionRange(s, s); } catch {}
          aim.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'deleteContentForward', data: null }));
          return;
        }
        if (hasSel && !mods.ctrl && !mods.alt && !mods.meta) {
          const dir = aim.selectionDirection === 'backward' ? 'backward' : 'forward';
          const anchor = dir === 'backward' ? e : s, focus = dir === 'backward' ? s : e;
          const moveSel = (next, collapsedNext) => {
            try {
              if (mods.shift) aim.setSelectionRange(Math.min(anchor, next), Math.max(anchor, next), next < anchor ? 'backward' : 'forward');
              else aim.setSelectionRange(collapsedNext, collapsedNext, 'none');
            } catch {}
          };
          if (spec.key === 'ArrowLeft') { moveSel(Math.max(0, focus - 1), s !== e ? s : Math.max(0, s - 1)); return; }
          if (spec.key === 'ArrowRight') { moveSel(Math.min(val.length, focus + 1), s !== e ? e : Math.min(val.length, e + 1)); return; }
          if (spec.key === 'Home') { moveSel(0, 0); return; }
          if (spec.key === 'End') { moveSel(val.length, val.length); return; }
        }
        if (spec.key === 'Enter' && aim.tagName === 'TEXTAREA' && !hasShortcut && hasSel) {
          setNativeValue(aim, val.slice(0, s) + '\n' + val.slice(e));
          try { aim.setSelectionRange(s + 1, s + 1); } catch {}
          aim.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertLineBreak', data: null }));
          return;
        }
        if (spec.printable && !hasShortcut && hasSel) {
          setNativeValue(aim, val.slice(0, s) + spec.key + val.slice(e));
          try { aim.setSelectionRange(s + spec.key.length, s + spec.key.length); } catch {}
          aim.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: spec.key }));
        }
      }
      if (spec.key === 'Enter' && !hasShortcut && aim.form && aim.tagName === 'INPUT') {
        try {
          if (typeof aim.form.requestSubmit === 'function') aim.form.requestSubmit();
          else aim.form.submit();
        } catch {}
      }
    }

    function insertTextDom(el, text, clear, atCaret = false) {
      if (el.isContentEditable) {
        if (clear) doc.execCommand?.('selectAll', false, null);
        else if (!atCaret) placeCaretAtEnd(el);
        if (!doc.execCommand?.('insertText', false, text)) {
          el.textContent = clear ? text : el.textContent + text;
          el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
      } else if (atCaret && !clear && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
        const val = String(el.value || '');
        const s = el.selectionStart, e = el.selectionEnd;
        setNativeValue(el, val.slice(0, s) + text + val.slice(e));
        try { el.setSelectionRange(s + text.length, s + text.length); } catch {}
        el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        el.dispatchEvent(new win.Event('change', { bubbles: true }));
      } else {
        const next = clear ? text : (String(el.value || '') + text);
        setNativeValue(el, next);
        placeCaretAtEnd(el);
        el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        el.dispatchEvent(new win.Event('change', { bubbles: true }));
      }
    }

    function findScrollable(start, dx, dy) {
      let cur = start && start.nodeType === 1 ? start : null;
      while (cur && cur !== doc.body && cur !== doc.documentElement) {
        const st = win.getComputedStyle(cur);
        const canY = dy && (st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight;
        const canX = dx && (st.overflowX === 'auto' || st.overflowX === 'scroll') && cur.scrollWidth > cur.clientWidth;
        if (canY || canX) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    // Match text BEFORE checking visibility or calling innerText so we avoid
    // layout/style flushes across hundreds of non-matching controls on heavy pages.
    function pickInteractive(textOf, needle, fastOf, nth = null, exact = false, roots = [doc]) {
      const n = needle.toLowerCase();
      const hasNth = Number.isInteger(nth) && nth >= 0;
      const allHits = [];
      let loose = null;
      for (let ri = 0; ri < roots.length; ri++) {
        const list = roots[ri].querySelectorAll(INTERACTIVE);
        for (let i = 0; i < list.length; i++) {
          const el = list[i];
          if (fastOf) {
            const raw = fastOf(el);
            if (!raw || !raw.toLowerCase().includes(n)) continue;
          }
          const text = textOf(el).toLowerCase();
          if (!text || !text.includes(n)) continue;
          const isExact = text === n;
          if (exact && !isExact) continue;
          if (!visible(el)) continue;
          if (hasNth) {
            allHits.push(el);
            if (allHits.length > nth) return allHits[nth];
          } else {
            if (isExact) return el;
            if (!loose || loose.contains(el)) loose = el; // the option, not the list box around it
          }
        }
      }
      return hasNth ? null : (exact ? null : loose);
    }

    function findByTextFallback(needle, nth = null, exact = false, roots = [doc]) {
      const n = needle.toLowerCase();
      const hasNth = Number.isInteger(nth) && nth >= 0;
      const allHits = [];
      let loose = null, visited = 0;
      for (let ri = 0; ri < roots.length && visited <= 25000; ri++) {
        const start = roots[ri] === doc ? doc.body : roots[ri];
        if (!start) continue;
        const walker = doc.createTreeWalker(start, 4 /* NodeFilter.SHOW_TEXT */);
        let node;
        while ((node = walker.nextNode()) && ++visited <= 25000) {
          const raw = node.nodeValue;
          if (!raw || raw.length > 500 || !raw.toLowerCase().includes(n)) continue;
          const el = node.parentElement;
          if (!el || SKIP_TAGS[el.tagName]) continue;
          const full = clean(el.textContent);
          if (!full || full.length > 160) continue;
          const low = full.toLowerCase();
          if (!low.includes(n)) continue;
          const isExact = low === n;
          if (exact && !isExact) continue;
          if (!visible(el)) continue;
          if (hasNth) {
            if (!allHits.includes(el)) allHits.push(el);
            if (allHits.length > nth) return allHits[nth];
          } else {
            if (isExact) return el;
            if (!loose) loose = el;
          }
        }
      }
      return hasNth ? null : (exact ? null : loose);
    }

    function queryVisibleNth(selector, nth = 0, roots = [doc]) {
      let seen = 0;
      for (let ri = 0; ri < roots.length; ri++) {
        const all = roots[ri].querySelectorAll(selector);
        for (let i = 0; i < all.length; i++) {
          if (!visible(all[i])) continue;
          if (seen === nth) return all[i];
          seen++;
        }
      }
      return null;
    }

    const ROLE_SEL = {
      button: 'button,summary,input[type="button"],input[type="submit"],input[type="reset"],input[type="image"],[role="button"]',
      link: 'a[href],[role="link"]',
      textbox: 'textarea,input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"]):not([type="range"]):not([type="number"]):not([type="search"]),[contenteditable="true"],[role="textbox"]',
      checkbox: 'input[type="checkbox"],[role="checkbox"]',
      radio: 'input[type="radio"],[role="radio"]',
      combobox: 'select,[role="combobox"]',
      listbox: 'select[multiple],select[size],[role="listbox"]',
      heading: 'h1,h2,h3,h4,h5,h6,[role="heading"]',
      img: 'img,[role="img"]',
      slider: 'input[type="range"],[role="slider"]',
      spinbutton: 'input[type="number"],[role="spinbutton"]',
      searchbox: 'input[type="search"],[role="searchbox"]',
      dialog: 'dialog,[role="dialog"]',
      listitem: 'li,[role="listitem"]',
      option: 'option,[role="option"]',
      navigation: 'nav,[role="navigation"]',
      main: 'main,[role="main"]',
    };
    const fastLabelOf = el => el.getAttribute?.('aria-label') || el.labels?.[0]?.textContent || el.getAttribute?.('placeholder') || el.alt || el.getAttribute?.('alt') || el.title || el.textContent || (el.type === 'password' || el.type === 'file' ? '' : el.value || '');

    function findByRole(roleRaw, nameRaw, nth = null, exact = false, roots = [doc]) {
      const role = String(roleRaw).trim().toLowerCase();
      const needle = nameRaw !== undefined && nameRaw !== null && String(nameRaw).trim() ? String(nameRaw).trim().toLowerCase() : null;
      const hasNth = Number.isInteger(nth) && nth >= 0;
      const sel = ROLE_SEL[role] || `[role="${role}"]`;
      const allHits = [];
      let loose = null;
      for (let ri = 0; ri < roots.length; ri++) {
        const nodes = roots[ri].querySelectorAll(sel);
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          if (implicitRole(el) !== role) continue;
          if (needle !== null) {
            const raw = fastLabelOf(el);
            if (!raw || !raw.toLowerCase().includes(needle)) continue;
            const lbl = labelOf(el).toLowerCase();
            if (!lbl || !lbl.includes(needle)) continue;
            const isExact = lbl === needle;
            if (exact && !isExact) continue;
            if (!visible(el)) continue;
            if (hasNth) {
              allHits.push(el);
              if (allHits.length > nth) return allHits[nth];
            } else {
              if (isExact) return el;
              if (!loose) loose = el;
            }
          } else {
            if (!visible(el)) continue;
            if (hasNth) {
              allHits.push(el);
              if (allHits.length > nth) return allHits[nth];
            } else {
              return el;
            }
          }
        }
      }
      return hasNth ? null : (exact || needle === null ? null : loose);
    }

    function resolveTarget(t = target) {
      const nth = Number.isInteger(t.nth) && t.nth >= 0 ? t.nth : null;
      const selNth = nth ?? 0;
      const exact = t.exact === true;
      const offset = t.offset && typeof t.offset === 'object' ? t.offset : null;
      if (t.ref) {
        if (!/^[a-z]\d+$/.test(t.ref)) return { error: `Invalid ref "${t.ref}"; use a ref from a browser read (e.g. "c0", "l2")` };
        const cached = win.__tvRefs?.get(t.ref);
        let el = (cached && cached.isConnected ? cached : null) || doc.querySelector(`[data-tv-ref="${t.ref}"]`);
        if (!el) {
          for (const sr of getShadowRoots()) { el = sr.querySelector(`[data-tv-ref="${t.ref}"]`); if (el) break; }
        }
        // Redrawn since the read: the one element that looks the same, when it was the only one of its kind (browser-snapshot.js).
        const was = !el && win.__tvSigs?.get(t.ref);
        if (was?.only) {
          const same = [doc, ...getShadowRoots()].flatMap(r => [...r.querySelectorAll(was.sig.slice(0, was.sig.indexOf('|')))]).filter(e => win.__tvSigOf(e) === was.sig && visible(e));
          if (same.length === 1) el = same[0];
        }
        return el && visible(el) ? { el, offset } : { error: `No visible element with ref ${t.ref}; read the pane again for fresh refs` };
      }
      if (t.selector) {
        try { doc.querySelector(t.selector); } catch { return { error: `Invalid selector "${String(t.selector).slice(0, 80)}"` }; }
        const el = queryVisibleNth(t.selector, selNth, [doc]) || (getShadowRoots().length ? queryVisibleNth(t.selector, selNth, [doc, ...getShadowRoots()]) : null);
        return el ? { el, offset } : { error: `Selector matched no visible element: ${String(t.selector).slice(0, 80)}` };
      }
      if (t.role) {
        const name = t.name ?? t.label ?? t.text;
        const el = findByRole(t.role, name, nth, exact, [doc]) || (getShadowRoots().length ? findByRole(t.role, name, nth, exact, [doc, ...getShadowRoots()]) : null);
        return el ? { el, offset } : { error: `No visible element with role "${t.role}"${name ? ` named "${String(name).slice(0, 80)}"` : ''}` };
      }
      if (t.text) {
        const needle = String(t.text);
        const fastText = el => el.textContent || el.value || el.getAttribute?.('aria-label') || el.alt || '';
        const textOf = el => clean(el.textContent || el.value || el.getAttribute?.('aria-label') || el.alt || '');
        const light = pickInteractive(textOf, needle, fastText, nth, exact, [doc]) || findByTextFallback(needle, nth, exact, [doc]);
        const el = light || (getShadowRoots().length ? (pickInteractive(textOf, needle, fastText, nth, exact, [doc, ...getShadowRoots()]) || findByTextFallback(needle, nth, exact, [doc, ...getShadowRoots()])) : null);
        // A list box or a focusable region holds the text somewhere: its middle would be another option.
        if (el) return { el: el.matches(INTERACTIVE) && !el.matches(LEAF) && findByTextFallback(needle, null, exact, [el]) || el, offset };
        // A read shows an icon button by its label, so agents ask for that as text. Only the whole label counts: a part
        // of one would win over the menu item that is about to appear.
        const named = act.gone ? {} : resolveTarget({ label: needle, exact: true, nth: t.nth, offset: t.offset });
        return named.el ? named : { error: `No visible element containing text "${needle.slice(0, 80)}"` };
      }
      if (t.label) {
        const needle = String(t.label);
        const fastLabel = el => el.getAttribute?.('aria-label') || el.labels?.[0]?.textContent || el.getAttribute?.('placeholder') || el.alt || el.getAttribute?.('alt') || el.title || el.textContent || (el.type === 'password' || el.type === 'file' ? '' : el.value || '');
        const light = pickInteractive(labelOf, needle, fastLabel, nth, exact, [doc]);
        const el = light || (getShadowRoots().length ? pickInteractive(labelOf, needle, fastLabel, nth, exact, [doc, ...getShadowRoots()]) : null);
        return el ? { el, offset } : { error: `No visible control labelled "${needle.slice(0, 80)}"` };
      }
      if (Number.isFinite(t.x) && Number.isFinite(t.y)) return { point: { x: t.x, y: t.y } };
      return {};
    }

    // The point that gets clicked (measure) has to be on screen, not just an edge of the element.
    function bringIntoView(el, force = false, offset = null) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2 + (Number(offset?.x) || 0), y = r.top + r.height / 2 + (Number(offset?.y) || 0);
      let inView = x >= 0 && y >= 0 && x < win.innerWidth && y < win.innerHeight;
      // Scrolled out of a list or panel: on screen by its numbers, but hidden, and the click would land elsewhere.
      for (let p = el.parentElement; inView && p && p !== doc.body && p !== doc.documentElement; p = p.parentElement) {
        const cs = win.getComputedStyle(p);
        if (cs.position === 'fixed') break;
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const c = p.getBoundingClientRect();
        inView = x >= c.left && y >= c.top && x < c.right && y < c.bottom;
      }
      if (force || !inView) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        follow.movingUntil = nowMs() + 200;
        return null;
      }
      return r;
    }

    const trackFollow = el => {
      if (!el || act.measureOnly) return;
      ensureFollowHooks();
      if (act.trackCursor !== false) follow.cur = el;
      if (act.noteId) follow.notes.set(String(act.noteId), el);
    };

    function resolvePointsList(rawPoints) {
      const out = [];
      for (let i = 0; i < rawPoints.length; i++) {
        const p = rawPoints[i];
        const r = resolveTarget(p || {});
        if (r.error) return { error: `${r.error} (points[${i}])` };
        if (r.el) { const m = measure(r.el, false, r.offset); out.push({ x: m.x, y: m.y }); }
        else if (r.point) out.push({ x: r.point.x, y: r.point.y });
        else return { error: `points[${i}] needs {ref|selector|text|label|x,y}` };
      }
      return { points: out };
    }

    if (act.phase === 'afterType') {
      const { el } = resolveTarget();
      const aim = el || deepActiveElement();
      const submitted = !!win.__tvSubFired;
      const enterPrevented = !!win.__tvEnterPrev;
      win.__tvSubOff?.();
      if (act.submit && aim?.form && aim.tagName !== 'TEXTAREA' && !submitted && !enterPrevented) {
        try {
          if (typeof aim.form.requestSubmit === 'function') aim.form.requestSubmit();
          else aim.form.submit();
        } catch {}
      }
      const valueLength = !aim ? 0 : (aim.isContentEditable ? String(aim.textContent || '').length : String(aim.value || '').length);
      return { ok: true, valueLength, ...state() };
    }

    if (act.phase === 'afterWheel') {
      // Wait briefly (event-driven, up to 28ms) if the native wheel event hasn't
      // cleared Chromium's compositor queue yet, so preventDefault() is never missed.
      if (!win.__tvWheelSeen) {
        const deadline = nowMs() + 28;
        while (!win.__tvWheelSeen && nowMs() < deadline) await sleep(3);
      }
      const prevented = !!win.__tvWheelPrev;
      win.__tvWheelOff?.();
      const sx = win.scrollX, sy = win.scrollY;
      const before = act.scrollBefore || {};
      const dx = Number(act.dx) || 0, dy = Number(act.dy) || 0;
      const scroller = findScrollable(deepElementFromPoint(act.x ?? 0, act.y ?? 0), dx, dy);
      const curX = scroller ? scroller.scrollLeft : sx;
      const curY = scroller ? scroller.scrollTop : sy;
      if (!prevented && act.fallbackScroll && curX === before.x && curY === before.y) {
        if (scroller) scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
        else win.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      }
      return { ok: true, prevented, scrollX: win.scrollX, scrollY: win.scrollY, ...state() };
    }

    if (act.phase === 'prepare') {
      const vw = win.innerWidth || 1, vh = win.innerHeight || 1;
      const active = deepActiveElement();
      const activeIsPassword = !!(active && active.tagName === 'INPUT' && active.type === 'password');
      let resolvedPoints = null;
      if (action === 'drag' && Array.isArray(act.points) && act.points.length >= 2) {
        const first = resolveTarget(act.points[0]);
        if (first.error) return { found: false, reason: `${first.error} (points[0])`, ...state() };
        if (first.el) bringIntoView(first.el, false, first.offset);
        const pr = resolvePointsList(act.points);
        if (pr.error) return { found: false, reason: pr.error, ...state() };
        resolvedPoints = pr.points;
        const startEl = first.el || deepElementFromPoint(resolvedPoints[0].x, resolvedPoints[0].y);
        const draggable = !!(startEl && startEl.closest?.('[draggable="true"]'));
        if (first.el) trackFollow(first.el); else follow.cur = null;
        return {
          found: true, x: resolvedPoints[0].x, y: resolvedPoints[0].y,
          outOfViewport: resolvedPoints.some(p => p.x < 0 || p.y < 0 || p.x >= vw || p.y >= vh),
          rect: first.el ? measure(first.el, false).rect : null,
          viewport: { w: vw, h: vh }, tag: startEl?.tagName?.toLowerCase() || '', label: startEl ? labelOf(startEl) : '',
          points: resolvedPoints, draggable, activeIsPassword, ...state(),
        };
      }
      const { el, point, offset, error } = resolveTarget();
      if (error) return { found: false, reason: error, ...state() };
      const preRect = el ? bringIntoView(el, false, offset) : null;
      const at = el ? measure(el, true, offset, preRect) : null;
      const x = at?.x ?? point?.x ?? inp.x ?? vw / 2;
      const y = at?.y ?? point?.y ?? inp.y ?? vh / 2;
      if (el) trackFollow(el); else if (point) follow.cur = null;
      let to = null;
      if (action === 'drag') {
        const toRes = resolveTarget(act.to || {});
        if (toRes.error) return { found: false, reason: `${toRes.error} (drag "to" target)`, ...state() };
        if (toRes.el) { const m = measure(toRes.el, false, toRes.offset); to = { x: m.x, y: m.y }; }
        else if (toRes.point) to = { x: toRes.point.x, y: toRes.point.y };
        else return { found: false, reason: 'drag needs a "to" target or "points" array', ...state() };
      }
      // What would really get a pointer event aimed at this element.
      let coveredBy = null;
      if (el && ['click', 'dblclick', 'mouseDown', 'hover', 'drag'].includes(action) && x >= 0 && y >= 0 && x < vw && y < vh) {
        const top = deepElementFromPoint(x, y);
        const holds = (a, b) => { for (let n = b; n; n = n.parentNode || n.host) if (n === a) return true; return false; };
        if (top && !holds(el, top) && !holds(top, el) && ![...(el.labels || [])].some(l => holds(l, top))) {
          coveredBy = { tag: top.tagName.toLowerCase(), label: top.tagName === 'IFRAME' ? String(top.title || top.src || '').slice(0, 120) : labelOf(top) };
        }
      }
      // Text aimed at a point is clicked in first: the field (or frame) there counts, not what has the focus now.
      const typing = action === 'type' || action === 'paste', under = !el && (point || !typing) ? deepElementFromPoint(x, y) : null;
      const aimEl = el || (action === 'press' || (typing && !(under && (under.tagName === 'IFRAME' || isEditable(under) || under.type === 'password'))) ? active : under);
      const isPassword = !!(aimEl && aimEl.tagName === 'INPUT' && aimEl.type === 'password');
      const editable = isEditable(aimEl);
      const specialValue = usesDomValueSetter(aimEl);
      const draggable = !!(aimEl && aimEl.closest?.('[draggable="true"]'));
      let preSelected = false;
      if (act.focusEl && el && !isPassword) {
        try { el.focus({ preventScroll: true }); } catch { try { el.focus(); } catch {} }
        if (act.selectAllOnFocus && editable && !specialValue) {
          if (el.isContentEditable) {
            preSelected = !!doc.execCommand?.('selectAll', false, null);
          } else if (typeof el.select === 'function') {
            try { el.select(); preSelected = true; } catch {}
          }
        } else if (act.appendCaret) {
          placeCaretAtEnd(el);
        }
      } else if (act.selectAllOnFocus && aimEl && aimEl === active && !isPassword && isEditable(aimEl) && !specialValue) {
        if (aimEl.isContentEditable) {
          preSelected = !!doc.execCommand?.('selectAll', false, null);
        } else if (typeof aimEl.select === 'function') {
          try { aimEl.select(); preSelected = true; } catch {}
        }
      } else if (act.appendCaret && aimEl && aimEl === active && !isPassword && isEditable(aimEl)) {
        placeCaretAtEnd(aimEl);
      }
      // A custom dropdown is no text field, but jumps to the entry you type: it takes the text as key presses.
      const takesKeys = typing && !editable && !isPassword && !!aimEl?.closest?.('[role="combobox"],[role="listbox"],[role="menu"],[role="tree"],[role="grid"]');
      if (act.trackSubmit && aimEl?.form) {
        win.__tvSubOff?.();
        win.__tvSubFired = false;
        win.__tvEnterPrev = false;
        const form = aimEl.form;
        const onSub = () => { win.__tvSubFired = true; };
        const onKey = e => { if (e.key === 'Enter' && e.defaultPrevented) win.__tvEnterPrev = true; };
        form.addEventListener('submit', onSub, { once: true });
        win.addEventListener('keydown', onKey);
        const timer = setTimeout(() => win.__tvSubOff?.(), 3000);
        win.__tvSubOff = () => { clearTimeout(timer); form.removeEventListener('submit', onSub); win.removeEventListener('keydown', onKey); win.__tvSubOff = null; };
      }
      let scrollBefore = null;
      if (action === 'wheel') {
        win.__tvWheelOff?.();
        win.__tvWheelPrev = false;
        win.__tvWheelSeen = false;
        const onWheel = e => { win.__tvWheelSeen = true; if (e.defaultPrevented) win.__tvWheelPrev = true; };
        win.addEventListener('wheel', onWheel);
        const timer = setTimeout(() => win.__tvWheelOff?.(), 2000);
        win.__tvWheelOff = () => { clearTimeout(timer); win.removeEventListener('wheel', onWheel); win.__tvWheelOff = null; };
        const scroller = findScrollable(deepElementFromPoint(x, y), act.dx || 0, act.dy || 0);
        scrollBefore = { x: scroller ? scroller.scrollLeft : win.scrollX, y: scroller ? scroller.scrollTop : win.scrollY };
      }
      return {
        found: true, x, y,
        noLayout: !win.innerWidth, outOfViewport: x < 0 || y < 0 || x >= vw || y >= vh || (!win.innerWidth && !['type', 'paste'].includes(action)),
        rect: at?.rect || null, viewport: { w: vw, h: vh },
        tag: at?.tag || aimEl?.tagName?.toLowerCase() || '',
        inputType: at?.inputType || aimEl?.type || '',
        label: at?.label || '',
        hasElement: !!el,
        ...(coveredBy ? { coveredBy } : {}),
        isPassword, activeIsPassword, editable, ...(takesKeys ? { takesKeys } : {}), specialValue, draggable, preSelected,
        ...(action === 'type' && aimEl && !isPassword ? {
          prevValueLength: aimEl.isContentEditable ? String(aimEl.textContent || '').length : String(aimEl.value || '').length,
          hasMaxLength: typeof aimEl.maxLength === 'number' && aimEl.maxLength >= 0,
        } : {}),
        isContentEditable: !!aimEl?.isContentEditable,
        ...(to ? { to } : {}),
        ...(scrollBefore ? { scrollBefore } : {}),
        ...state(),
      };
    }

    if (action === 'waitFor') {
      const gone = act.gone === true;
      const wantEnabled = act.enabled === true;
      const urlContains = typeof act.urlContains === 'string' && act.urlContains.length ? act.urlContains : null;
      const hasT = !!(target.ref || target.selector || target.text || target.label || target.role || (Number.isFinite(target.x) && Number.isFinite(target.y)));
      const timeoutMs = Math.max(0, Math.min(15000, Number.isFinite(act.timeoutMs) ? act.timeoutMs : 5000));
      const checkNow = (forceShadow = false) => {
        _shadowRoots = null;
        if (forceShadow && win.__tvShadowCache) win.__tvShadowCache.dirty = true;
        if (urlContains && !String(doc.location.href || '').includes(urlContains)) return null;
        if (!hasT) return { found: true, acted: true, ...state() };
        const res = resolveTarget();
        if (gone) return !res.el && !res.point ? { found: true, acted: true, gone: true, ...state() } : null;
        if (res.el) {
          if (wantEnabled && isDisabled(res.el)) return null;
          return { found: true, acted: true, ...measure(res.el, true, res.offset), ...state() };
        }
        if (res.point) return { found: true, acted: true, x: res.point.x, y: res.point.y, rect: null, viewport: { w: win.innerWidth || 1, h: win.innerHeight || 1 }, tag: '', label: '', ...state() };
        return null;
      };
      const immediate = checkNow();
      if (immediate) return immediate;
      if (timeoutMs === 0) return { found: false, acted: false, reason: `Timed out waiting for target${gone ? ' to disappear' : ''}`, ...state() };
      return await new Promise(resolve => {
        let done = false, scheduled = false, obs = null, timer = 0, poll = 0;
        const finish = value => {
          if (done) return;
          done = true;
          clearTimeout(timer); clearInterval(poll);
          if (obs) try { obs.disconnect(); } catch {}
          if (urlContains) {
            win.removeEventListener('hashchange', onUrl);
            win.removeEventListener('popstate', onUrl);
          }
          resolve(value);
        };
        const probe = (forceShadow = false) => { scheduled = false; if (done) return; const hit = checkNow(forceShadow); if (hit) finish(hit); };
        const schedule = () => { if (scheduled || done) return; scheduled = true; setTimeout(() => probe(false), 4); };
        const onUrl = () => probe(false);
        if (urlContains) {
          win.addEventListener('hashchange', onUrl, { passive: true });
          win.addEventListener('popstate', onUrl, { passive: true });
        }
        try {
          obs = new win.MutationObserver(schedule);
          obs.observe(doc.documentElement || doc, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'aria-hidden', 'disabled', 'aria-disabled', 'open'] });
        } catch {}
        let pollTicks = 0;
        poll = setInterval(() => probe(++pollTicks % 5 === 0), 50);
        timer = setTimeout(() => finish({ found: false, acted: false, reason: `Timed out after ${timeoutMs}ms waiting for target${gone ? ' to disappear' : ''}`, ...state() }), timeoutMs);
      });
    }

    if (act.phase === 'resolve') {
      const { el, point, offset, error } = resolveTarget();
      if (error) return { found: false, reason: error, ...state() };
      if (el) {
        if (!act.measureOnly) bringIntoView(el);
        trackFollow(el);
        return { found: true, ...measure(el, true, offset), ...state() };
      }
      const at = point || { x: inp.x || win.innerWidth / 2, y: inp.y || win.innerHeight / 2 };
      return { found: true, x: at.x, y: at.y, rect: null, viewport: { w: win.innerWidth, h: win.innerHeight }, tag: '', label: '', ...state() };
    }

    // phase === 'perform' or default single-phase 'run'.
    const { el, point, offset, error } = resolveTarget();
    if (error) return { found: false, acted: false, reason: error, ...state() };
    let preRect = null;
    if (el) {
      const scrollElWithDelta = action === 'scroll' && (Number.isFinite(act.dx) || Number.isFinite(act.dy));
      preRect = bringIntoView(el, action === 'scroll' && !scrollElWithDelta);
    }
    const at = el ? measure(el, true, offset, preRect) : null;
    const vw = win.innerWidth || 1, vh = win.innerHeight || 1;
    const x = at?.x ?? point?.x ?? (action === 'mouseDown' || action === 'mouseUp' || action === 'wheel' ? inp.x : vw / 2);
    const y = at?.y ?? point?.y ?? (action === 'mouseDown' || action === 'mouseUp' || action === 'wheel' ? inp.y : vh / 2);
    const base = at || { x, y, rect: null, viewport: { w: vw, h: vh }, tag: '', label: '' };
    if (el) trackFollow(el);
    else if (point) follow.cur = null;

    if (action === 'comment') {
      return { found: true, acted: true, ...base, ...state() };
    }
    if (action === 'release') {
      const res = await actOnBrowserPage(doc, { phase: 'releaseAll' });
      return { found: true, acted: true, ...base, ...res };
    }
    const hitOf = h => {
      if (!h) return null;
      const t = h.tagName?.toLowerCase() || '';
      return { tag: t, label: (t === 'body' || t === 'html' || t === 'canvas') ? '' : labelOf(h) };
    };

    if (action === 'hover' || action === 'move') {
      const mods = mergeMods(inp.mods, parseMods(act.modifiers));
      const segments = act.fast ? 1 : Math.max(1, Math.min(200, Math.round(Number(act.segments)) || 1));
      const durationMs = act.fast ? 0 : Math.max(0, Math.min(5000, Number(act.durationMs) || 0));
      const sx = inp.x, sy = inp.y;
      const moveStart = nowMs();
      let hit = null;
      for (let i = 1; i <= segments; i++) {
        const px = segments === 1 ? x : sx + (x - sx) * (i / segments);
        const py = segments === 1 ? y : sy + (y - sy) * (i / segments);
        hit = movePointerTo(px, py, mods, inp.buttons, el);
        if (durationMs > 0 && i < segments) {
          const wait = moveStart + durationMs * i / segments - nowMs();
          if (wait > 0) await sleep(wait);
        }
      }
      if (!hit && !point) return { found: false, acted: false, reason: 'No element at the target point', ...state() };
      return { found: true, acted: true, ...base, ...state() };
    }
    if (action === 'mouseDown') {
      const [bNum, bMask] = getButton(act.button);
      const mods = mergeMods(inp.mods, parseMods(act.modifiers));
      const detail = Math.max(1, Math.min(3, Math.round(Number(act.clickCount)) || 1));
      const alreadyThere = inp.x === x && inp.y === y;
      const hit = movePointerTo(x, y, mods, inp.buttons, el);
      if (!hit) return { found: false, acted: false, reason: 'No element at the target point', ...state() };
      if (!act.fast && !alreadyThere) await sleep(12);
      inp.buttons |= bMask;
      pointerEv(hit, 'pointerdown', x, y, bNum, inp.buttons, mods);
      const ok = mouseEv(hit, 'mousedown', x, y, bNum, inp.buttons, mods, detail);
      if (ok && bNum === 0) { try { hit.focus?.({ preventScroll: true }); } catch {} }
      // No contextmenu here: on Windows a real right press fires it on release
      // (dispatched by mouseUp below), matching the native trusted path.
      return { found: true, acted: true, hit: hitOf(hit), ...base, ...state() };
    }
    if (action === 'mouseUp') {
      const [bNum, bMask] = getButton(act.button);
      const mods = mergeMods(inp.mods, parseMods(act.modifiers));
      const detail = Math.max(1, Math.min(3, Math.round(Number(act.clickCount)) || 1));
      const wasHeld = !!(inp.buttons & bMask);
      // Move (button still held) to the release point first: apps tracking a
      // drag from moves must see the final segment, not a teleporting up.
      const hit = movePointerTo(x, y, mods, inp.buttons, el) || deepElementFromPoint(x, y) || el || doc.body;
      inp.buttons &= ~bMask;
      pointerEv(hit, 'pointerup', x, y, bNum, inp.buttons, mods);
      mouseEv(hit, 'mouseup', x, y, bNum, inp.buttons, mods, detail);
      if (bNum === 2 && wasHeld) mouseEv(hit, 'contextmenu', x, y, 2, inp.buttons, mods, 0);
      return { found: true, acted: true, hit: hitOf(hit), ...base, ...state() };
    }
    if (action === 'click' || action === 'dblclick') {
      // Physical hit wins over the resolved element: dispatching straight to
      // el clicked THROUGH covering overlays (unlike a real mouse, and unlike
      // the native path). Child elements still bubble to el's handlers.
      const aim = deepElementFromPoint(x, y) || el;
      if (!aim) return { found: false, acted: false, reason: 'No element at the target point', ...state() };
      const [bNum, bMask] = getButton(act.button);
      const mods = mergeMods(inp.mods, parseMods(act.modifiers));
      const clickCount = Math.max(1, Math.min(3, Math.round(Number(act.clickCount)) || (action === 'dblclick' ? 2 : 1)));
      const holdMs = Math.max(0, Math.min(5000, Number(act.holdMs) || 0));
      const hit = aim;
      movePointerTo(x, y, mods, inp.buttons, hit);
      for (let c = 1; c <= clickCount; c++) {
        const downButtons = inp.buttons | bMask;
        pointerEv(hit, 'pointerdown', x, y, bNum, downButtons, mods);
        const okDown = mouseEv(hit, 'mousedown', x, y, bNum, downButtons, mods, c);
        if (okDown && bNum === 0 && c === 1) { try { hit.focus?.({ preventScroll: true }); } catch {} }
        if (holdMs > 0) await sleep(holdMs);
        pointerEv(hit, 'pointerup', x, y, bNum, inp.buttons, mods);
        mouseEv(hit, 'mouseup', x, y, bNum, inp.buttons, mods, c);
        if (bNum === 0) mouseEv(hit, 'click', x, y, 0, inp.buttons, mods, c);
        else mouseEv(hit, 'auxclick', x, y, bNum, inp.buttons, mods, c);
        if (bNum === 2) mouseEv(hit, 'contextmenu', x, y, 2, inp.buttons, mods, 0);
      }
      if (bNum === 0 && clickCount >= 2) mouseEv(hit, 'dblclick', x, y, 0, inp.buttons, mods, 2);
      return { found: true, acted: true, hit: hitOf(hit), ...base, ...state() };
    }
    if (action === 'drag') {
      const [bNum, bMask] = getButton(act.button);
      const mods = mergeMods(inp.mods, parseMods(act.modifiers));
      let pts;
      let startEl = el;
      if (Array.isArray(act.points) && act.points.length >= 2) {
        const first = resolveTarget(act.points[0]);
        if (first.error) return { found: false, acted: false, reason: `${first.error} (points[0])`, ...base, ...state() };
        if (first.el) { bringIntoView(first.el); startEl = first.el; trackFollow(first.el); }
        const pr = resolvePointsList(act.points);
        if (pr.error) return { found: false, acted: false, reason: pr.error, ...base, ...state() };
        pts = pr.points;
      } else {
        const toRes = resolveTarget(act.to || {});
        if (toRes.error) return { found: false, acted: false, reason: `${toRes.error} (drag "to" target)`, ...base, ...state() };
        let end = null;
        if (toRes.el) { bringIntoView(toRes.el); end = measure(toRes.el, false, toRes.offset); }
        else if (toRes.point) end = { x: toRes.point.x, y: toRes.point.y };
        if (!end) return { found: false, acted: false, reason: 'drag needs a "to" target or "points" array', ...base, ...state() };
        pts = [{ x, y }, { x: end.x, y: end.y }];
      }
      const p0 = pts[0], pEnd = pts[pts.length - 1];
      // Physical topmost element at the start point wins (see click): a
      // resolved-but-covered start element must not receive the pointerdown.
      startEl = deepElementFromPoint(p0.x, p0.y) || startEl;
      if (!startEl) return { found: false, acted: false, reason: 'No element at the drag start point', ...state() };
      const draggableEl = startEl.closest?.('[draggable="true"]');
      const useHtml5 = act.html5 === true || (act.html5 !== false && bNum === 0 && !!draggableEl);
      // Default drawing path (no explicit segments/durationMs, pointer drag):
      // compile the stroke (see compileStrokeTV) instead of 1 move per leg.
      // Explicit timing and HTML5 DnD keep the legacy interpolation exactly.
      let compiledDurationMs = null;
      let compiledStrokeInfo = null;
      if (!useHtml5 && !act.fast && act.segments === undefined && act.durationMs === undefined && pts.length >= 2) {
        const compiled = compileStrokeTV(pts);
        if (compiled.points.length >= 2) {
          pts = compiled.points; compiledDurationMs = compiled.durationMs;
          compiledStrokeInfo = { count: compiled.points.length, snappedClosed: compiled.snappedClosed === true, durationMs: compiled.durationMs, emittedPoints: compiled.points };
        }
      }
      const totalSegs = act.fast
        ? pts.length - 1
        : compiledDurationMs !== null
          ? pts.length - 1
          : Math.max(1, Math.min(200, Math.round(Number(act.segments)) || (pts.length === 2 ? 12 : pts.length - 1)));
      const durationMs = act.fast
        ? 0
        : compiledDurationMs !== null
          ? compiledDurationMs
          : Math.max(0, Math.min(5000, Number(act.durationMs) || 0));
      const legs = pts.length - 1;
      const segsPerLeg = pts.length === 2 ? totalSegs : Math.max(1, Math.round(totalSegs / legs));
      const totalSteps = segsPerLeg * legs;
      const delay = totalSteps > 0 ? durationMs / totalSteps : 0;
      const downButtons = inp.buttons | bMask;
      const alreadyAtStart = inp.x === p0.x && inp.y === p0.y;
      movePointerTo(p0.x, p0.y, mods, inp.buttons, startEl);
      if (!act.fast && !alreadyAtStart) await sleep(16);
      pointerEv(startEl, 'pointerdown', p0.x, p0.y, bNum, downButtons, mods);
      mouseEv(startEl, 'mousedown', p0.x, p0.y, bNum, downButtons, mods, 1);
      if (useHtml5 && typeof win.DragEvent === 'function') {
        const dt = typeof win.DataTransfer === 'function' ? new win.DataTransfer() : null;
        const dragEv = (node, type, px, py) => node?.dispatchEvent(new win.DragEvent(type, {
          bubbles: true, cancelable: true, clientX: px, clientY: py, ...screenOf(px, py),
          dataTransfer: dt, view: win, ...modInit(mods),
        }));
        const src = draggableEl || startEl;
        const started = dragEv(src, 'dragstart', p0.x, p0.y);
        const dragStartAt = nowMs();
        if (started !== false) {
          let lastOver = null, stepIdx = 0;
          for (let leg = 0; leg < legs; leg++) {
            const a = pts[leg], b = pts[leg + 1];
            for (let i = 1; i <= segsPerLeg; i++) {
              const px = a.x + (b.x - a.x) * (i / segsPerLeg), py = a.y + (b.y - a.y) * (i / segsPerLeg);
              inp.x = px; inp.y = py;
              const over = deepElementFromPoint(px, py) || src;
              if (over !== lastOver) {
                if (lastOver) dragEv(lastOver, 'dragleave', px, py);
                dragEv(over, 'dragenter', px, py);
                lastOver = over;
              }
              dragEv(over, 'dragover', px, py);
              stepIdx++;
              if (durationMs > 0 && stepIdx < totalSteps) {
                const wait = dragStartAt + durationMs * stepIdx / totalSteps - nowMs();
                if (wait > 0) await sleep(wait);
              }
            }
          }
          const dropTarget = deepElementFromPoint(pEnd.x, pEnd.y) || lastOver || src;
          dragEv(dropTarget, 'drop', pEnd.x, pEnd.y);
          dragEv(src, 'dragend', pEnd.x, pEnd.y);
          return { found: true, acted: true, html5: true, dragFrom: { x: Math.round(p0.x), y: Math.round(p0.y) }, dragTo: { x: Math.round(pEnd.x), y: Math.round(pEnd.y) }, points: pts, segments: totalSteps, ...base, x: p0.x, y: p0.y, ...state() };
        }
      }
      let stepIdx = 0;
      let dragStartAt = nowMs();
      for (let leg = 0; leg < legs; leg++) {
        const a = pts[leg], b = pts[leg + 1];
        for (let i = 1; i <= segsPerLeg; i++) {
          const px = a.x + (b.x - a.x) * (i / segsPerLeg), py = a.y + (b.y - a.y) * (i / segsPerLeg);
          movePointerTo(px, py, mods, downButtons, startEl);
          stepIdx++;
          if (stepIdx < totalSteps) {
            if (compiledDurationMs !== null) {
              // Per-step sleep with a 16ms floor, no catch-up bursts (twin of
              // the native path): at 8ms pace the guest coalesces moves within
              // a frame and intermediate events are lost. Reliability first.
              await sleep(Math.max(16, delay));
            } else if (durationMs > 0) {
              const wait = dragStartAt + durationMs * stepIdx / totalSteps - nowMs();
              if (wait > 0) await sleep(wait);
            }
          }
        }
      }
      const endEl = deepElementFromPoint(pEnd.x, pEnd.y) || startEl;
      inp.x = pEnd.x; inp.y = pEnd.y;
      pointerEv(endEl, 'pointerup', pEnd.x, pEnd.y, bNum, inp.buttons, mods);
      mouseEv(endEl, 'mouseup', pEnd.x, pEnd.y, bNum, inp.buttons, mods, 1);
      if (bNum === 2) mouseEv(endEl, 'contextmenu', pEnd.x, pEnd.y, 2, inp.buttons, mods, 0);
      return { found: true, acted: true, hit: hitOf(startEl), dragFrom: { x: Math.round(p0.x), y: Math.round(p0.y) }, dragTo: { x: Math.round(pEnd.x), y: Math.round(pEnd.y) }, points: pts, segments: totalSteps, stroke: compiledStrokeInfo || { count: pts.length, segments: totalSteps, legacy: true, ...(act.fast ? { fast: true } : {}) }, ...base, x: p0.x, y: p0.y, ...state() };
    }
    if (action === 'wheel') {
      const mods = mergeMods(inp.mods, parseMods(act.modifiers));
      const dx = Number.isFinite(act.dx) ? act.dx : 0;
      const dy = Number.isFinite(act.dy) ? act.dy : 0;
      const steps = Math.max(1, Math.min(40, Math.round(Number(act.steps)) || 1));
      const aim = el || deepElementFromPoint(x, y) || doc.body || doc.documentElement;
      movePointerTo(x, y, mods, inp.buttons, aim);
      const sdx = dx / steps, sdy = dy / steps;
      let anyPrevented = false;
      for (let i = 0; i < steps; i++) {
        const ok = aim.dispatchEvent(new win.WheelEvent('wheel', {
          bubbles: true, cancelable: true, deltaX: sdx, deltaY: sdy, deltaMode: 0,
          clientX: x, clientY: y, ...screenOf(x, y), view: win, ...modInit(mods),
        }));
        if (!ok) anyPrevented = true;
        if (!act.fast && i < steps - 1) await sleep(12);
      }
      if (!anyPrevented && !mods.ctrl && !mods.meta && (dx || dy)) {
        const scroller = findScrollable(aim, dx, dy);
        if (scroller) scroller.scrollBy({ left: dx, top: dy, behavior: 'instant' });
        else win.scrollBy({ left: dx, top: dy, behavior: 'instant' });
      }
      return { found: true, acted: true, prevented: anyPrevented, scrollX: win.scrollX, scrollY: win.scrollY, ...base, ...state() };
    }
    if (action === 'select') {
      if (!el || el.tagName !== 'SELECT') return { found: !!el, acted: false, reason: 'select needs a <select> target', ...base, ...state() };
      if (isDisabled(el)) return { found: true, acted: false, reason: 'Target <select> is disabled', ...base, ...state() };
      const opts = [...el.options];
      const toArr = v => (Array.isArray(v) ? v : v !== undefined ? [v] : null);
      const wantVals = toArr(act.value)?.map(v => String(v));
      const wantLabels = toArr(act.label ?? act.text)?.map(v => clean(v).toLowerCase());
      const wantIdxs = toArr(act.index)?.map(v => Number(v));
      const matched = new Set();
      if (wantVals) {
        for (const wv of wantVals) {
          const hit = opts.find(o => o.value === wv);
          if (!hit) return { found: true, acted: false, reason: `No option with value "${wv}"`, ...base, ...state() };
          matched.add(hit);
        }
      } else if (wantLabels) {
        for (const wl of wantLabels) {
          const hit = opts.find(o => clean(o.label || o.textContent).toLowerCase() === wl)
            || opts.find(o => clean(o.label || o.textContent).toLowerCase().includes(wl));
          if (!hit) return { found: true, acted: false, reason: `No option matching label "${wl}"`, ...base, ...state() };
          matched.add(hit);
        }
      } else if (wantIdxs) {
        for (const wi of wantIdxs) {
          if (!Number.isInteger(wi) || wi < 0 || wi >= opts.length) return { found: true, acted: false, reason: `Option index ${wi} out of range (0–${opts.length - 1})`, ...base, ...state() };
          matched.add(opts[wi]);
        }
      } else {
        return { found: true, acted: false, reason: 'select needs value, label (or text), or index', ...base, ...state() };
      }
      el.focus();
      if (el.multiple) {
        for (const o of opts) o.selected = matched.has(o);
      } else {
        const first = [...matched][0];
        el.selectedIndex = first.index;
      }
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      const selected = [...el.selectedOptions].map(o => ({ value: o.value, label: clean(o.label || o.textContent), index: o.index }));
      return { found: true, acted: true, selected, ...base, ...state() };
    }
    if (action === 'check') {
      if (!el) return { found: false, acted: false, reason: 'check needs a checkbox, radio, or switch target', ...state() };
      if (isDisabled(el)) return { found: true, acted: false, reason: 'Target control is disabled', ...base, ...state() };
      const cur = readCheckedState(el);
      if (cur === null) return { found: true, acted: false, reason: `Target <${el.tagName.toLowerCase()}> is not a checkbox, radio, or switch`, ...base, ...state() };
      const want = act.checked !== false;
      if (cur === want) return { found: true, acted: true, checked: cur, changed: false, ...base, ...state() };
      if (el.tagName === 'INPUT' && el.type === 'radio' && !want) {
        return { found: true, acted: false, reason: 'A native radio button cannot be unchecked directly; check another radio in the group', ...base, ...state() };
      }
      el.focus?.({ preventScroll: true });
      el.click();
      const next = readCheckedState(el);
      return { found: true, acted: true, checked: next, changed: next !== cur, ...base, ...state() };
    }
    if (action === 'type') {
      const aim = el || deepActiveElement();
      if (!aim || aim === doc.body || aim === doc.documentElement) {
        if (!el) return { found: false, acted: false, reason: 'No focused text field; pass a target or click an input first', ...state() };
      }
      if (aim.type === 'password') return { found: true, acted: false, reason: 'Refusing to type into a password field; the user types credentials themselves', ...base, ...state() };
      if (!isEditable(aim)) return { found: true, acted: false, reason: `Target <${aim.tagName.toLowerCase()}> is not a text field`, ...base, ...state() };
      if (el) aim.focus();
      const text = String(act.text ?? '');
      const clear = act.clear !== undefined ? act.clear === true : !!el;
      // Turbo (fast) typing ignores per-character delayMs: one atomic insert.
      const delayMs = act.fast ? 0 : Math.max(0, Math.min(200, Number(act.delayMs) || 0));
      const atCaret = !el && !clear;
      if (delayMs > 0 && !usesDomValueSetter(aim)) {
        if (clear) insertTextDom(aim, '', true);
        else if (!atCaret) placeCaretAtEnd(aim);
        const chars = [...text];
        for (let i = 0; i < chars.length; i++) {
          const ch = chars[i];
          const sp = parseKey(ch === '\n' ? 'Enter' : ch === '\t' ? 'Tab' : ch);
          const m = mergeMods(inp.mods, sp.mods);
          const ok = keyEv(aim, 'keydown', sp, m);
          if (ok && (sp.printable || sp.key === 'Enter')) keyEv(aim, 'keypress', sp, m);
          if (ok) applyDomKeyEffect(aim, sp, m);
          keyEv(aim, 'keyup', sp, m);
          if (i < chars.length - 1) await sleep(delayMs);
        }
        aim.dispatchEvent(new win.Event('change', { bubbles: true }));
      } else {
        insertTextDom(aim, text, clear, atCaret);
      }
      if (act.submit) {
        const sp = parseKey('Enter');
        const m = mergeMods(inp.mods, sp.mods);
        const ok = keyEv(aim, 'keydown', sp, m);
        if (ok) keyEv(aim, 'keypress', sp, m);
        if (ok && aim.form && aim.tagName !== 'TEXTAREA') {
          try {
            if (typeof aim.form.requestSubmit === 'function') aim.form.requestSubmit();
            else aim.form.submit();
          } catch {}
        }
        keyEv(aim, 'keyup', sp, m);
      }
      return { found: true, acted: true, valueLength: aim.isContentEditable ? aim.textContent.length : aim.value.length, ...base, ...state() };
    }
    if (action === 'paste') {
      const aim = el || deepActiveElement() || doc.body;
      if (aim?.type === 'password') return { found: true, acted: false, reason: 'Refusing to paste into a password field; the user enters credentials themselves', ...base, ...state() };
      if (el) aim.focus?.();
      const text = String(act.text ?? '');
      let prevented = false;
      if (typeof win.ClipboardEvent === 'function' && typeof win.DataTransfer === 'function') {
        const dt = new win.DataTransfer();
        dt.setData('text/plain', text);
        const ok = aim.dispatchEvent(new win.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
        if (!ok) prevented = true;
      }
      if (!prevented && isEditable(aim)) {
        insertTextDom(aim, text, false, !el);
      }
      return { found: true, acted: true, prevented, length: text.length, ...base, ...state() };
    }
    if (action === 'keyDown') {
      const aim = el || deepActiveElement() || doc.body;
      if (el) aim?.focus?.();
      const sp = parseKey(act.key, act.modifiers);
      if (sp.held) throw new Error('Press keys held together with action "press", or keyDown them one by one');
      if (sp.modKey) {
        inp.mods[sp.modKey] = true;
        keyEv(aim, 'keydown', sp, inp.mods);
      } else {
        for (const mk of ['ctrl', 'shift', 'alt', 'meta']) {
          if (sp.mods[mk] && !inp.mods[mk]) {
            inp.mods[mk] = true;
            const [key, code, keyCode] = MOD_TO_DOM[mk];
            keyEv(aim, 'keydown', { key, code, keyCode }, inp.mods);
          }
        }
        const repeat = inp.keys.has(sp.key);
        inp.keys.add(sp.key);
        const m = mergeMods(inp.mods, sp.mods);
        const ok = keyEv(aim, 'keydown', sp, m, repeat);
        if (ok && (sp.printable || sp.key === 'Enter') && !m.ctrl && !m.alt && !m.meta) keyEv(aim, 'keypress', sp, m, repeat);
        if (ok) applyDomKeyEffect(aim, sp, m);
      }
      return { found: true, acted: true, ...base, ...state() };
    }
    if (action === 'keyUp') {
      const aim = el || deepActiveElement() || doc.body;
      const sp = parseKey(act.key, act.modifiers);
      if (sp.held) throw new Error('keyUp the held keys one by one, or use release');
      if (sp.modKey) {
        inp.mods[sp.modKey] = false;
        keyEv(aim, 'keyup', sp, inp.mods);
      } else {
        inp.keys.delete(sp.key);
        keyEv(aim, 'keyup', sp, mergeMods(inp.mods, sp.mods));
        for (const mk of ['ctrl', 'shift', 'alt', 'meta']) {
          if (sp.mods[mk] && inp.mods[mk]) {
            inp.mods[mk] = false;
            const [key, code, keyCode] = MOD_TO_DOM[mk];
            keyEv(aim, 'keyup', { key, code, keyCode }, inp.mods);
          }
        }
      }
      return { found: true, acted: true, ...base, ...state() };
    }
    if (action === 'press') {
      const aim = el || deepActiveElement() || doc.body;
      aim?.focus?.();
      const sp = parseKey(act.key, act.modifiers);
      const repeat = Math.max(1, Math.min(50, Math.round(Number(act.repeat)) || 1));
      const holdMs = Math.max(0, Math.min(5000, Number(act.holdMs) || 0));
      const m = mergeMods(inp.mods, sp.mods);
      for (const h of sp.held || []) keyEv(aim, 'keydown', h, m);
      for (let i = 0; i < repeat; i++) {
        const added = [];
        for (const mk of ['ctrl', 'shift', 'alt', 'meta']) {
          if (sp.mods[mk] && !inp.mods[mk] && mk !== sp.modKey) {
            added.push(mk);
            const [key, code, keyCode] = MOD_TO_DOM[mk];
            keyEv(aim, 'keydown', { key, code, keyCode }, m);
          }
        }
        const ok = keyEv(aim, 'keydown', sp, m);
        if (ok && (sp.printable || sp.key === 'Enter') && !m.ctrl && !m.alt && !m.meta) keyEv(aim, 'keypress', sp, m);
        if (ok) applyDomKeyEffect(aim, sp, m);
        if (holdMs > 0) await sleep(holdMs);
        keyEv(aim, 'keyup', sp, m);
        for (let j = added.length - 1; j >= 0; j--) {
          const [key, code, keyCode] = MOD_TO_DOM[added[j]];
          keyEv(aim, 'keyup', { key, code, keyCode }, inp.mods);
        }
        if (!act.fast && i < repeat - 1) await sleep(10);
      }
      for (const h of (sp.held || []).reverse()) keyEv(aim, 'keyup', h, m);
      return { found: true, acted: true, repeat, ...base, ...state() };
    }
    if (action === 'scroll') {
      const behavior = act.smooth ? 'smooth' : 'instant';
      const hasDelta = Number.isFinite(act.dx) || Number.isFinite(act.dy);
      if (el && hasDelta) el.scrollBy({ left: act.dx || 0, top: act.dy || 0, behavior });
      else if (el) bringIntoView(el);
      else win.scrollBy({ left: act.dx || 0, top: act.dy ?? Math.round(vh * 0.9), behavior });
      follow.movingUntil = nowMs() + (act.smooth ? 500 : 120);
      return { found: true, acted: true, scrollX: win.scrollX, scrollY: win.scrollY, ...base, ...state() };
    }
    if (action === 'upload') {
      const aim = el || deepElementFromPoint(x, y);
      if (!aim) return { found: false, acted: false, reason: 'No element at the target point', ...state() };
      const files = Array.isArray(act.files) ? act.files : [];
      if (!files.length) return { found: true, acted: false, reason: 'upload needs files [{name, text|dataBase64, type?}]', ...base, ...state() };
      const makeFile = f => {
        let bytes;
        if (typeof f.dataBase64 === 'string') {
          const bin = atob(f.dataBase64);
          bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        } else {
          bytes = new win.TextEncoder().encode(String(f.text ?? ''));
        }
        return new win.File([bytes], String(f.name || 'upload.bin'), { type: String(f.type || '') });
      };
      const fileObjs = files.map(makeFile);
      const dt = new win.DataTransfer();
      for (const fo of fileObjs) dt.items.add(fo);
      let mode;
      if (aim.tagName === 'INPUT' && aim.type === 'file') {
        aim.files = dt.files;
        aim.dispatchEvent(new win.Event('input', { bubbles: true }));
        aim.dispatchEvent(new win.Event('change', { bubbles: true }));
        mode = 'input';
      } else {
        mode = 'drop';
        const dragEv = (type) => {
          if (typeof win.DragEvent === 'function') {
            aim.dispatchEvent(new win.DragEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...screenOf(x, y), dataTransfer: dt, view: win }));
          } else {
            aim.dispatchEvent(new win.MouseEvent(type === 'drop' ? 'drop' : type, { bubbles: true, cancelable: true, clientX: x, clientY: y, view: win }));
          }
        };
        dragEv('dragenter');
        dragEv('dragover');
        const dropped = typeof win.DragEvent === 'function'
          ? aim.dispatchEvent(new win.DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: y, ...screenOf(x, y), dataTransfer: dt, view: win }))
          : true;
        dragEv('dragleave');
        if (!dropped && aim.tagName === 'INPUT') { /* already handled above */ }
      }
      return { found: true, acted: true, mode, files: fileObjs.map(f => ({ name: f.name, size: f.size, type: f.type })), ...base, ...state() };
    }
    return { found: true, acted: false, reason: `Unknown action ${action}`, ...base, ...state() };
  }

  // Builds an evaluate program string for executeJavaScript (CDP injection, so page CSP
  // 'unsafe-eval' does not apply). The expression source is inlined (into an async IIFE), a
  // returned function is invoked once, promise results are awaited unless awaitPromise===false,
  // and the value is serialized safely: circular -> '[circular]', depth -> '[max-depth]',
  // arrays capped at 50, bigint/non-finite -> strings, Date/Map/Set/RegExp/Error/DOM nodes
  // tagged, undefined -> value null with valueType 'undefined'. Guest throws return
  // {__tvError: stack} as a VALUE (never a page-level uncaught error).
  // Single-round-trip, CSP-safe wait: the expression is interpolated into the
  // injected program (so no eval/new Function inside the page) and polled in
  // the guest until truthy or timeout. Returns {__tvOk, found, value, ...}.
  function browserWaitUntilProgram(expression, timeoutMs = 5000, intervalMs = 8) {
    function __tvSer(v, d, seen) {
      if (v === null) return null;
      const t = typeof v;
      if (t === 'undefined') return null;
      if (t === 'number') return Number.isFinite(v) ? v : String(v);
      if (t === 'bigint') return v.toString();
      if (t === 'boolean') return v;
      if (t === 'string') return v.length > 100000 ? v.slice(0, 100000) + '…[truncated]' : v;
      if (t === 'symbol') return String(v);
      if (t === 'function') return { __function: v.name || 'anonymous' };
      if (v instanceof Date) return { __date: isNaN(v.getTime()) ? null : v.toISOString() };
      if (v instanceof RegExp) return { __regexp: String(v) };
      if (v instanceof Error) return { __error: v.message, stack: String(v.stack || '').slice(0, 2000) };
      if (typeof Node !== 'undefined' && v instanceof Node) {
        return v.nodeType === 1
          ? { __node: v.tagName.toLowerCase(), id: v.id || '', text: String(v.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200) }
          : { __node: String(v.nodeName || '').toLowerCase() };
      }
      if (d >= 5) return '[max-depth]';
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      try {
        if (Array.isArray(v) || ArrayBuffer.isView(v)) { const all = Array.from(v), cap = d ? 200 : 2000; return all.length > cap ? [...all.slice(0, cap).map(x => __tvSer(x, d + 1, seen)), `…[+${all.length - cap} more]`] : all.map(x => __tvSer(x, d + 1, seen)); }
        if (v instanceof Map) return { __map: [...v.entries()].slice(0, 50).map(([k, val]) => [__tvSer(k, d + 1, seen), __tvSer(val, d + 1, seen)]) };
        if (v instanceof Set) return { __set: [...v].slice(0, 50).map(x => __tvSer(x, d + 1, seen)) };
        const out = {};
        const keys = Object.keys(v).slice(0, 100);
        for (let i = 0; i < keys.length; i++) out[keys[i]] = __tvSer(v[keys[i]], d + 1, seen);
        return out;
      } catch (e) { return '[unserializable: ' + String(e && e.message || e).slice(0, 100) + ']'; }
      finally { seen.delete(v); }
    }
    const expr = String(expression ?? '').replace(/;\s*$/, '');
    const ms = Math.max(0, Math.min(15000, Number.isFinite(timeoutMs) ? timeoutMs : 5000));
    const iv = Math.max(4, Math.min(100, Number.isFinite(intervalMs) ? intervalMs : 8));
    return '(async()=>{try{'
      + 'const __ser=(' + __tvSer.toString() + ');'
      + 'const __tvTO={};'
      + 'const __expr=()=>(\n' + expr + '\n);'
      + 'const __deadline=Date.now()+' + ms + ';'
      + 'let __err="";'
      + 'for(;;){'
      + 'let __v,__threw=false;'
      + 'try{__v=__expr();if(typeof __v==="function")__v=__v();'
      + 'if(__v&&(typeof __v==="object"||typeof __v==="function")&&typeof __v.then==="function"){'
      + 'let __t=0;const __w=Promise.resolve(__v).then(v=>({ok:true,v}),e=>({ok:false,e}));'
      + 'const __r=await Promise.race([__w,new Promise(r=>{__t=setTimeout(()=>r(__tvTO),Math.max(0,__deadline-Date.now()));})]);clearTimeout(__t);'
      + 'if(__r===__tvTO)__v=undefined;'
      + 'else if(!__r.ok){__threw=true;__err=String(__r.e&&__r.e.message||__r.e);__v=undefined;}'
      + 'else __v=__r.v;'
      + '}'
      + '}catch(e){__threw=true;__err=String(e&&e.message||e);}'
      + 'if(!__threw&&__v)return{__tvOk:true,found:true,value:__ser(__v,0,new WeakSet()),valueType:typeof __v};'
      + 'if(Date.now()>=__deadline)return{__tvOk:true,found:false,timedOut:true,...(__err?{error:__err}:{})};'
      + 'await new Promise(r=>setTimeout(r,' + iv + '));'
      + '}'
      + '}catch(e){return{__tvError:String(e&&e.stack||e)};}})()';
  }

  function browserEvalProgram(expression, awaitPromise = true) {
    function __tvSer(v, d, seen) {
      if (v === null) return null;
      const t = typeof v;
      if (t === 'undefined') return null;
      if (t === 'number') return Number.isFinite(v) ? v : String(v);
      if (t === 'bigint') return v.toString();
      if (t === 'boolean') return v;
      if (t === 'string') return v.length > 100000 ? v.slice(0, 100000) + '…[truncated]' : v;
      if (t === 'symbol') return String(v);
      if (t === 'function') return { __function: v.name || 'anonymous' };
      if (v instanceof Date) return { __date: isNaN(v.getTime()) ? null : v.toISOString() };
      if (v instanceof RegExp) return { __regexp: String(v) };
      if (v instanceof Error) return { __error: v.message, stack: String(v.stack || '').slice(0, 2000) };
      if (typeof Node !== 'undefined' && v instanceof Node) {
        return v.nodeType === 1
          ? { __node: v.tagName.toLowerCase(), id: v.id || '', text: String(v.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200) }
          : { __node: String(v.nodeName || '').toLowerCase() };
      }
      if (d >= 5) return '[max-depth]';
      if (seen.has(v)) return '[circular]';
      seen.add(v);
      try {
        if (Array.isArray(v) || ArrayBuffer.isView(v)) { const all = Array.from(v), cap = d ? 200 : 2000; return all.length > cap ? [...all.slice(0, cap).map(x => __tvSer(x, d + 1, seen)), `…[+${all.length - cap} more]`] : all.map(x => __tvSer(x, d + 1, seen)); }
        if (v instanceof Map) return { __map: [...v.entries()].slice(0, 50).map(([k, val]) => [__tvSer(k, d + 1, seen), __tvSer(val, d + 1, seen)]) };
        if (v instanceof Set) return { __set: [...v].slice(0, 50).map(x => __tvSer(x, d + 1, seen)) };
        const out = {};
        const keys = Object.keys(v).slice(0, 100);
        for (let i = 0; i < keys.length; i++) out[keys[i]] = __tvSer(v[keys[i]], d + 1, seen);
        return out;
      } catch (e) { return '[unserializable: ' + String(e && e.message || e).slice(0, 100) + ']'; }
      finally { seen.delete(v); }
    }
    const expr = String(expression ?? '').replace(/;\s*$/, '');
    const awaitFlag = awaitPromise === false ? 'false' : 'true';
    return '(async() => { try { let __v = (' + expr + '); if (typeof __v === "function") __v = __v();'
      + ' const __pending = !!(__v && (typeof __v === "object" || typeof __v === "function") && typeof __v.then === "function");'
      + ' if (__pending && ' + awaitFlag + ') __v = await __v;'
      + ' const __ser = (' + __tvSer.toString() + ');'
      + ' if (__pending && !' + awaitFlag + ') return { __tvOk: true, pending: true, value: null, valueType: typeof __v };'
      + ' return { __tvOk: true, value: __ser(__v, 0, new WeakSet()), valueType: __v === undefined ? "undefined" : typeof __v };'
      + ' } catch (e) { return { __tvError: String(e && e.stack || e) }; } })()';
  }

  // Runs inside a page (stringified in app.js too): highlight the hovered element, resolve with
  // the clicked one's selector/text/HTML, or null on Escape or window.__tvPickCancel().
  function pickPageElement(accent) {
    return new Promise(resolve => {
      window.__tvPickCancel?.();
      const box = document.createElement('div');
      box.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;display:none;box-sizing:border-box;border:2px solid ${accent};background:color-mix(in srgb,${accent} 15%,transparent);border-radius:2px`;
      document.documentElement.appendChild(box);
      const cursor = new CSSStyleSheet();
      cursor.replaceSync('*, *::before, *::after { cursor: crosshair !important; }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, cursor];
      const esc = s => (window.CSS?.escape ? CSS.escape(s) : s);
      const selectorOf = el => {
        const parts = [];
        for (let n = el; n && n.nodeType === 1 && n !== document.documentElement && parts.length < 6; n = n.parentElement) {
          if (n.id && document.querySelectorAll('#' + esc(n.id)).length === 1) { parts.unshift('#' + esc(n.id)); break; }
          let part = n.localName;
          const same = n.parentElement ? [...n.parentElement.children].filter(c => c.localName === n.localName) : [];
          if (same.length > 1) part += `:nth-of-type(${same.indexOf(n) + 1})`;
          parts.unshift(part);
        }
        return parts.join(' > ');
      };
      const move = e => {
        const r = e.target.getBoundingClientRect();
        Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      };
      const swallow = e => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
      const swallowed = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'dblclick'];
      const done = value => {
        removeEventListener('mousemove', move, true);
        removeEventListener('click', click, true);
        removeEventListener('keydown', key, true);
        swallowed.forEach(t => removeEventListener(t, swallow, true));
        box.remove();
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== cursor);
        delete window.__tvPickCancel;
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(value)));
      };
      const click = e => {
        swallow(e);
        const el = e.target, html = el.outerHTML;
        const r = el.getBoundingClientRect(), x = Math.max(0, r.left), y = Math.max(0, r.top);
        const rect = { x: Math.floor(x), y: Math.floor(y), width: Math.ceil(Math.min(innerWidth, r.right) - x), height: Math.ceil(Math.min(innerHeight, r.bottom) - y) };
        done({ url: location.href, selector: selectorOf(el), rect,
          text: (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 500),
          html: html.length > 4000 ? html.slice(0, 4000) + '\n<!-- … truncated -->' : html });
      };
      const key = e => { if (e.key === 'Escape') { swallow(e); done(null); } };
      addEventListener('mousemove', move, true);
      addEventListener('click', click, true);
      addEventListener('keydown', key, true);
      swallowed.forEach(t => addEventListener(t, swallow, true));
      window.__tvPickCancel = () => done(null);
    });
  }

  actOnBrowserPage.pickPageElement = pickPageElement;
  actOnBrowserPage.browserEvalProgram = browserEvalProgram;
  actOnBrowserPage.browserWaitUntilProgram = browserWaitUntilProgram;
  if (typeof module !== 'undefined' && module.exports) module.exports = actOnBrowserPage;
  else { globalThis.actOnBrowserPage = actOnBrowserPage; globalThis.pickPageElement = pickPageElement; globalThis.browserEvalProgram = browserEvalProgram; globalThis.browserWaitUntilProgram = browserWaitUntilProgram; }
})();
