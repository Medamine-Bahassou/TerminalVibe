// Shared, fixed read-only snapshot for iframe documents and Electron guests.
// Self-contained: serialized via toString(), so no outer references are allowed.
(function () {
  function snapshotBrowserPage(doc, options = {}) {
    const maxChars = options.maxChars ?? 20000, offset = options.offset ?? 0;
    if (!Number.isInteger(maxChars) || maxChars < 1 || maxChars > 100000 ||
        !Number.isInteger(offset) || offset < 0) throw new Error('Use maxChars 1–100000 and a nonnegative integer offset');
    const full = options.full === true;
    const viewportOnly = options.viewportOnly === true;
    const noText = options.noText === true;
    const noRects = options.noRects === true;
    const shadow = options.shadow !== false;
    const maxLinks = full ? Infinity : (Number.isInteger(options.maxLinks) && options.maxLinks >= 0 ? Math.min(options.maxLinks, 500) : 100);
    const maxControls = full ? Infinity : (Number.isInteger(options.maxControls) && options.maxControls >= 0 ? Math.min(options.maxControls, 500) : 100);
    const limit = (value, size) => full ? value : value.slice(0, size);
    const win = doc.defaultView;
    const vw = win.innerWidth || 0, vh = win.innerHeight || 0;
    const visibleRect = el => {
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return null;
      } else {
        const style = win.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return null;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      if (viewportOnly && !(r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw)) return null;
      return r;
    };
    const fastText = el => {
      if (!el) return '';
      // textContent (no layout flush) rather than innerText; `.trim()` keeps labels compact.
      return (el.textContent || '').replace(/\s+/g, ' ').trim();
    };
    let scopeRoot = doc;
    if (typeof options.selector === 'string' && options.selector.trim()) {
      let foundScope = null;
      try { foundScope = doc.querySelector(options.selector); } catch { return { __tvError: `Invalid snapshot selector "${options.selector.slice(0, 80)}"` }; }
      if (!foundScope) {
        return {
          url: doc.location.href, title: doc.title, readyState: doc.readyState,
          viewport: { w: vw, h: vh, dpr: win.devicePixelRatio || 1 },
          scroll: { x: Math.round(win.scrollX || 0), y: Math.round(win.scrollY || 0), w: Math.round(doc.documentElement?.scrollWidth || vw), h: Math.round(doc.documentElement?.scrollHeight || vh) },
          focused: null, text: '', offset: 0, totalChars: 0, truncated: false,
          links: [], linksTruncated: false, controls: [], controlsTruncated: false,
          selectorMatched: false,
          limitations: 'Main document and open shadow DOM; nested frames, closed shadow DOM, canvas and images may contain additional content.'
        };
      }
      scopeRoot = foundScope;
    }
    const roots = [scopeRoot];
    if (shadow) {
      if (scopeRoot.shadowRoot) roots.push(scopeRoot.shadowRoot);
      const now = win.performance ? win.performance.now() : Date.now();
      const cache = scopeRoot === doc ? win.__tvShadowCache : null;
      if (cache && !cache.dirty && now - cache.at < 250) {
        for (let i = 0; i < cache.roots.length; i++) if (cache.roots[i].host?.isConnected) roots.push(cache.roots[i]);
      } else {
        const found = [];
        const scan = (root, depth) => {
          if (depth > 6 || roots.length >= 200) return;
          const all = root.querySelectorAll('*');
          for (let i = 0; i < all.length && roots.length < 200; i++) {
            const sr = all[i].shadowRoot;
            if (sr) { roots.push(sr); found.push(sr); scan(sr, depth + 1); }
          }
        };
        scan(scopeRoot, 0);
        if (cache) { cache.roots = found; cache.at = now; cache.dirty = false; }
      }
    }
    const refs = new Map();
    const elToRef = new WeakMap();
    const tagRef = (el, ref) => {
      refs.set(ref, el);
      elToRef.set(el, ref);
      if (el.getAttribute('data-tv-ref') !== ref) el.setAttribute('data-tv-ref', ref);
    };
    const collect = (selector, cap, skip, skipRect) => {
      const items = [];
      let truncated = false;
      if (cap === 0) return { items, truncated: false };
      for (let ri = 0; ri < roots.length; ri++) {
        const nodes = roots[ri].querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          if (skip && skip(el)) continue;
          const r = visibleRect(el);
          if (!r || (skipRect && skipRect(el, r))) continue;
          if (items.length >= cap) { truncated = true; return { items, truncated }; }
          items.push([el, r]);
        }
      }
      return { items, truncated };
    };
    const packRect = r => [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    const CONTROL_SEL = 'input, textarea, select, button, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="listbox"], [role="menuitem"], [role="option"], [role="slider"], [role="textbox"], summary, [contenteditable="true"], [draggable="true"], canvas';
    const textHost = scopeRoot === doc ? doc.body : scopeRoot;
    const text = noText ? '' : (textHost?.innerText || '');
    const linkSet = collect('a[href]', maxLinks);
    const controlSet = collect(CONTROL_SEL, maxControls, el => el.tagName === 'A' && el.hasAttribute('href'), (el, r) => el.tagName === 'CANVAS' && (r.width < 20 || r.height < 20));
    const pendingTags = [];
    const links = linkSet.items.map(([el, r], i) => {
      const ref = `l${i}`;
      pendingTags.push([el, ref]);
      elToRef.set(el, ref);
      return {
        ref, text: limit(fastText(el) || el.getAttribute('aria-label') || '', 500), url: el.href,
        ...(noRects ? {} : { rect: packRect(r) }),
      };
    });
    const isTruthyAttr = (el, name) => el.getAttribute(name) === 'true';
    const controls = controlSet.items.map(([el, r], i) => {
      const ref = `c${i}`;
      pendingTags.push([el, ref]);
      elToRef.set(el, ref);
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || '';
      const isSecret = el.type === 'password' || el.type === 'file';
      const item = {
        ref, tag, type: el.type || role || '', name: el.name || '',
        label: limit(el.getAttribute('aria-label') || fastText(el.labels?.[0]) || el.placeholder || el.alt || el.getAttribute('alt') || el.title || (tag === 'canvas' ? '' : fastText(el)), 500),
        ...(isSecret ? { redacted: true } : tag === 'canvas' ? {} : { value: limit(String(el.isContentEditable ? el.textContent || '' : el.value || ''), 2000) }),
        ...(noRects ? {} : { rect: packRect(r) }),
      };
      if (el.disabled || isTruthyAttr(el, 'aria-disabled')) item.disabled = true;
      if (el.readOnly || isTruthyAttr(el, 'aria-readonly')) item.readonly = true;
      if (el.checked || isTruthyAttr(el, 'aria-checked')) item.checked = true;
      if (isTruthyAttr(el, 'aria-pressed')) item.pressed = true;
      if (isTruthyAttr(el, 'aria-selected')) item.selected = true;
      if (isTruthyAttr(el, 'aria-expanded')) item.expanded = true;
      if (el.draggable === true && el.getAttribute('draggable') === 'true') item.draggable = true;
      if (tag === 'select') {
        const cap = full ? el.options.length : Math.min(el.options.length, 30);
        const opts = [];
        for (let oi = 0; oi < cap; oi++) {
          const o = el.options[oi];
          opts.push({ value: limit(o.value, 200), label: limit(o.label || o.textContent || '', 200), ...(o.selected ? { selected: true } : {}) });
        }
        item.options = opts;
        if (el.multiple) item.multiple = true;
      }
      return item;
    });
    let active = doc.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    let focused = null;
    if (active && active !== doc.body && active !== doc.documentElement) {
      const fTag = active.tagName.toLowerCase();
      const isPw = active.type === 'password';
      const editable = !!(active.isContentEditable || fTag === 'textarea' || (fTag === 'input' && !['password', 'file', 'checkbox', 'radio', 'hidden', 'submit', 'button', 'reset', 'image'].includes(active.type)));
      focused = {
        tag: fTag, type: active.type || '', id: active.id || '', name: active.name || '',
        role: active.getAttribute?.('role') || '',
        label: limit(active.getAttribute?.('aria-label') || active.labels?.[0]?.innerText || active.placeholder || active.title || '', 120),
        ...(elToRef.has(active) ? { ref: elToRef.get(active) } : {}),
        ...(editable ? { editable: true } : {}),
        ...(isPw ? { redacted: true } : {}),
      };
    }
    const inp = win.__tvInput;
    const activeMods = inp ? Object.keys(inp.mods || {}).filter(k => inp.mods[k]) : [];
    const inputState = inp && (inp.buttons || inp.keys?.size || activeMods.length)
      ? { x: Math.round(inp.x || 0), y: Math.round(inp.y || 0), buttons: inp.buttons || 0, ...(activeMods.length ? { mods: activeMods } : {}), ...(inp.keys?.size ? { keys: [...inp.keys] } : {}) }
      : undefined;
    const de = doc.documentElement;
    // Apply data-tv-ref after all reads so attribute writes never dirty layout mid-snapshot.
    for (let i = 0; i < pendingTags.length; i++) tagRef(pendingTags[i][0], pendingTags[i][1]);
    win.__tvRefs = refs;
    return {
      url: doc.location.href, title: doc.title, readyState: doc.readyState,
      viewport: { w: vw, h: vh, dpr: win.devicePixelRatio || 1 },
      scroll: { x: Math.round(win.scrollX || 0), y: Math.round(win.scrollY || 0), w: Math.round(de?.scrollWidth || vw), h: Math.round(de?.scrollHeight || vh) },
      focused,
      ...(inputState ? { input: inputState } : {}),
      text: full || noText ? text : text.slice(offset, offset + maxChars), offset, totalChars: text.length,
      truncated: !full && !noText && offset + maxChars < text.length,
      links, linksTruncated: linkSet.truncated,
      controls, controlsTruncated: controlSet.truncated,
      limitations: 'Main document and open shadow DOM; nested frames, closed shadow DOM, canvas and images may contain additional content.'
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = snapshotBrowserPage;
  else globalThis.snapshotBrowserPage = snapshotBrowserPage;
})();
