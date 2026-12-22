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
    // Scene-revision observer, installed unconditionally on first use (any
    // path: scoped, shadow:false, main doc) so `revision` is never fabricated.
    // Separate from the shadow-cache observer: watches childList + characterData
    // + attributes (text/class/visibility changes bump the revision; shadow-DOM
    // internals and canvas pixels remain invisible to it). One bump per batch.
    try {
      if (win && !win.__tvRevHooked) {
        win.__tvRevHooked = true;
        const ro = new win.MutationObserver(() => { win.__tvRev = (win.__tvRev || 0) + 1; });
        ro.observe(doc.documentElement || doc, { childList: true, subtree: true, characterData: true, attributes: true });
      }
    } catch { try { win.__tvRevHooked = false; } catch {} }
    const vw = win.innerWidth || 0, vh = win.innerHeight || 0;
    const visibleRect = el => {
      if (typeof el.checkVisibility === 'function') {
        if (!el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return null;
      } else {
        const style = win.getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return null;
      }
      // Rects discarded (noRects without viewport filter): the BCR is pure cost.
      if (noRects && !viewportOnly) return SENTINEL_RECT;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return null;
      if (viewportOnly && !(r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw)) return null;
      return r;
    };
    const SENTINEL_RECT = { x: 0, y: 0, top: 0, left: 0, right: 1, bottom: 1, width: 1, height: 1 };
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
          revision: win.__tvRev || 0,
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
      const cache = scopeRoot === doc ? (win.__tvShadowCache ??= { at: 0, dirty: true, roots: [], hooked: false }) : null;
      // Install the dirty-flag observer here too (the act path installs its own):
      // without it a read-only guest never marks the cache dirty and a 250ms TTL
      // made the cache useless across RPC-spaced reads. With childList mutations
      // tracked, a clean cache is trusted for 2s (hosts re-validated below;
      // imperative attachShadow on an existing host is the one miss, bounded by TTL).
      if (cache && !cache.hooked) {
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
          cache.hooked = true;
        } catch { cache.hooked = false; }
      }
      if (cache && !cache.dirty && now - cache.at < (cache.hooked ? 2000 : 250)) {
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
    // An element keeps its ref for as long as it lives, so refs from an earlier read stay right after the page
    // changed, and only new elements get new ones.
    const ids = win.__tvRefIds || (win.__tvRefIds = { of: new WeakMap(), l: 0, c: 0 });
    const refOf = (el, kind) => { let ref = ids.of.get(el); if (ref?.[0] !== kind) ids.of.set(el, ref = kind + ids[kind]++); return ref; };
    const tagRef = (el, ref) => {
      refs.set(ref, el);
      elToRef.set(el, ref);
      if (el.getAttribute('data-tv-ref') !== ref) el.setAttribute('data-tv-ref', ref);
    };
    // One union query per root partitioned into links/controls (was two full
    // selector traversals per root). Per-category order is document order either
    // way; an <a href> matching the control selector is a link only, exactly as
    // the old control skip predicate (`el.tagName === 'A' && hasAttribute('href')`).
    const collectBoth = (maxLinksCap, maxControlsCap, CONTROL_SEL) => {
      const links = [], controls = [];
      let linksTruncated = false, controlsTruncated = false;
      if (maxLinksCap === 0 && maxControlsCap === 0) return { links, controls, linksTruncated, controlsTruncated };
      const union = maxControlsCap === 0 ? 'a[href]' : maxLinksCap === 0 ? CONTROL_SEL : `a[href], ${CONTROL_SEL}`;
      for (let ri = 0; ri < roots.length; ri++) {
        if (linksTruncated && controlsTruncated) break;
        const nodes = roots[ri].querySelectorAll(union);
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          const isLink = el.tagName === 'A' && el.hasAttribute('href');
          if (isLink && maxLinksCap === 0) continue;
          if (!isLink && maxControlsCap === 0) continue;
          const r = visibleRect(el);
          if (!r) continue;
          if (!isLink && el.tagName === 'CANVAS' && (r.width < 20 || r.height < 20)) continue;
          if (isLink) {
            if (links.length >= maxLinksCap) { linksTruncated = true; if (controlsTruncated) break; continue; }
            links.push([el, r]);
          } else {
            if (controls.length >= maxControlsCap) { controlsTruncated = true; if (linksTruncated) break; continue; }
            controls.push([el, r]);
          }
        }
      }
      return { links, controls, linksTruncated, controlsTruncated };
    };
    const packRect = r => [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    const CONTROL_SEL = 'input, textarea, select, button, [role="button"], [role="tab"], [role="checkbox"], [role="radio"], [role="switch"], [role="combobox"], [role="listbox"], [role="menuitem"], [role="option"], [role="slider"], [role="textbox"], summary, [contenteditable="true"], [draggable="true"], canvas';
    const textHost = scopeRoot === doc ? doc.body : scopeRoot;
    // Capped text path for small first-page reads: innerText computes the ENTIRE
    // rendered text (full style+layout flush, multi-MB string on big pages) only
    // for the host to slice out maxChars. A visibility-pruned tree walk collects
    // just past the cap (style recalc only, no layout) — whitespace/block breaks
    // approximate innerText. Exact innerText is kept for full/paginated reads;
    // when the walk truncates, totalChars reports the cap+1 lower bound and
    // `truncated` stays truthful (the next page at offset>0 takes the exact path).
    const BLOCK_TAGS = new Set(['ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TD', 'TH', 'TR', 'UL']);
    const cappedVisibleText = (root, cap) => {
      let out = '', hitCap = false;
      // display:none prunes the subtree (no descendant can override it).
      // visibility:hidden does NOT prune: a descendant may re-set visible, and
      // its computed visibility then reports visible — text nodes are gated on
      // their parent element's effective visibility. <pre>/pre-* whitespace
      // is preserved verbatim. Returns [trimmedText, hitCap].
      const walk = (node, inPre) => {
        if (out.length >= cap) { hitCap = true; return; }
        let st = null;
        try { st = win.getComputedStyle(node); } catch {}
        if (st && st.display === 'none') return;
        const vis = st ? st.visibility : null;
        const pre = inPre || node.tagName === 'PRE' || (st && typeof st.whiteSpace === 'string' && st.whiteSpace.startsWith('pre'));
        const isBlock = BLOCK_TAGS.has(node.tagName);
        if (isBlock && out && !out.endsWith('\n')) out += '\n';
        const kids = node.childNodes;
        for (let i = 0; i < kids.length && out.length < cap; i++) {
          const child = kids[i];
          if (child.nodeType === 3) {
            if (vis !== 'hidden') out += pre ? (child.textContent || '') : (child.textContent || '').replace(/\s+/g, ' ');
          } else if (child.nodeType === 1) {
            const tag = child.tagName;
            if (tag === 'BR') { if (!out.endsWith('\n')) out += '\n'; continue; }
            if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEXTAREA' || tag === 'IFRAME' || tag === 'SELECT') continue;
            walk(child, pre);
            if (BLOCK_TAGS.has(tag) && out && !out.endsWith('\n')) out += '\n';
          }
        }
        if (out.length >= cap) hitCap = true;
      };
      walk(root, false);
      return [out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), hitCap];
    };
    let text = '', textCapped = false;
    if (!noText && textHost) {
      if (!full && maxChars <= 8000) {
        // Same walk for every page (offset included) so pagination seams align
        // within capped mode; deep offsets walk further but still skip layout.
        const [walked, hitCap] = cappedVisibleText(textHost, offset + maxChars + 64);
        text = walked;
        textCapped = hitCap && walked.length > offset + maxChars;
      } else {
        text = textHost.innerText || '';
      }
    }
    const both = collectBoth(maxLinks, maxControls, CONTROL_SEL);
    const linkSet = { items: both.links, truncated: both.linksTruncated };
    const controlSet = { items: both.controls, truncated: both.controlsTruncated };
    const pendingTags = [];
    const links = linkSet.items.map(([el, r]) => {
      const ref = refOf(el, 'l');
      pendingTags.push([el, ref]);
      elToRef.set(el, ref);
      return {
        ref, text: limit(fastText(el) || el.getAttribute('aria-label') || '', 500), url: el.href,
        ...(noRects ? {} : { rect: packRect(r) }),
      };
    });
    const isTruthyAttr = (el, name) => el.getAttribute(name) === 'true';
    const controls = controlSet.items.map(([el, r]) => {
      const ref = refOf(el, 'c');
      pendingTags.push([el, ref]);
      elToRef.set(el, ref);
      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || '';
      const isSecret = el.type === 'password' || el.type === 'file';
      const item = {
        ref, tag, type: el.type || role || '', name: el.name || '',
        label: limit(el.getAttribute('aria-label') || fastText(el.labels?.[0]) || el.placeholder || el.alt || el.getAttribute('alt') || el.title || (tag === 'canvas' ? '' : fastText(el)), 500),
        ...(isSecret ? { redacted: true } : tag === 'canvas' ? {} : { value: limit(String(el.isContentEditable ? (full ? el.textContent || '' : (el.textContent || '').slice(0, 2000)) : el.value || ''), 2000) }),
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
      revision: win.__tvRev || 0,
      viewport: { w: vw, h: vh, dpr: win.devicePixelRatio || 1 },
      scroll: { x: Math.round(win.scrollX || 0), y: Math.round(win.scrollY || 0), w: Math.round(de?.scrollWidth || vw), h: Math.round(de?.scrollHeight || vh) },
      focused,
      ...(inputState ? { input: inputState } : {}),
      ...(scopeRoot === doc && !offset && !noText && win.length ? { iframes: win.length } : {}),
      text: full || noText ? text : text.slice(offset, offset + maxChars), offset, totalChars: textCapped ? offset + maxChars + 1 : text.length,
      truncated: textCapped || (!full && !noText && offset + maxChars < text.length),
      links, linksTruncated: linkSet.truncated,
      controls, controlsTruncated: controlSet.truncated,
      limitations: 'Main document and open shadow DOM; nested frames, closed shadow DOM, canvas and images may contain additional content.'
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = snapshotBrowserPage;
  else globalThis.snapshotBrowserPage = snapshotBrowserPage;
})();
