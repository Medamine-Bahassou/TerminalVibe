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
    // Pages redraw: the calendar's "next month" is a new element after every click, but the same button to anyone who
    // looks at it. sigs: what each ref looked like, so a new element takes over the ref of the gone one it replaces, and
    // browser-act.js finds the one that is there now.
    const sigOf = win.__tvSigOf || (win.__tvSigOf = el => [el.tagName, el.getAttribute('role') || '', el.type || '', (el.getAttribute('aria-label') || el.title || el.placeholder
      || (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) ? el.name || el.id : el.textContent) || '').replace(/\s+/g, ' ').trim().slice(0, 80)].join('|'));
    let orphans = null;
    const inherit = (el, kind) => {
      if (options.outline !== true || !win.__tvSigs) return null;
      if (!orphans) {
        orphans = new Map();
        for (const [ref, s] of win.__tvSigs) if (s.last && !s.el.deref()?.isConnected) { const k = ref[0] + s.sig; if (!orphans.has(k)) orphans.set(k, []); orphans.get(k).push(ref); }
      }
      return (orphans.size && orphans.get(kind + sigOf(el))?.shift()) || null;
    };
    const refOf = (el, kind) => { let ref = ids.of.get(el); if (ref?.[0] !== kind) ids.of.set(el, ref = inherit(el, kind) || kind + ids[kind]++); return ref; };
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
    // The page as one text in reading order, with each control at the place where it is ("Lamp Oslo $49 [c5 Add]"):
    // no matching up of separate lists, and the least to read. Refs are the same as in links and controls.
    const outlineOf = (root, cap) => {
      const lines = [], extra = [];
      let cur = '', curEl = null, nodes = 0;
      const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
      const q = s => `"${clip(s, 80).replace(/"/g, "'")}"`;
      const flush = () => { const t = cur.replace(/\s+/g, ' ').replace(/^(\| )+|( \|)+$/g, '').trim(); if (t && t !== '-' && t !== '#') lines.push([t, curEl]); cur = ''; curEl = null; };
      const add = (s, el) => { curEl ||= el; cur += s; };
      const named = el => {
        const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(id => fastText(el.getRootNode().getElementById?.(id))).join(' ').trim();
        const own = n => [...n.childNodes].map(k => k.nodeType === 3 ? k.data : k.nodeType !== 1 || /^(SELECT|TEXTAREA|SCRIPT|STYLE)$/.test(k.tagName) ? '' : ' ' + own(k) + ' ').join('');
        return el.getAttribute('aria-label') || by || (el.labels?.[0] ? own(el.labels[0]).replace(/\s+/g, ' ').trim() : '');
      };
      // An icon button without a name: what its icon or its code calls it is better than nothing.
      const hint = el => {
        const pic = el.querySelector('img[alt]:not([alt=""]), svg title, [aria-label], [title]');
        const t = el.title || (pic && (pic.getAttribute('alt') || pic.getAttribute('aria-label') || pic.getAttribute('title') || fastText(pic)));
        if (t) return t;
        const icon = el.querySelector('svg, i, use, img'), cls = e => typeof e?.className === 'string' ? e.className : e?.className?.baseVal || '';
        const raw = [el.dataset.testid, icon?.dataset?.icon, icon?.getAttribute?.('href'), (cls(icon).match(/(?:icon|fa|ph|lucide|bi|mdi)-[\w-]+/) || [])[0], el.id, (cls(el).match(/[\w-]*(?:close|menu|search|cart|delete|remove|edit|next|prev|play|more|add)[\w-]*/i) || [])[0]].find(Boolean);
        return raw ? '~' + clip(raw.replace(/^.*#/, ''), 40) : '';
      };
      const shown = el => (el.children.length ? el.innerText ?? el.textContent : el.textContent) || '';
      const flags = el => {
        const on = n => el.getAttribute(n) === 'true';
        return (el.disabled || on('aria-disabled') ? ' disabled' : '') + (el.readOnly || on('aria-readonly') ? ' readonly' : '') + (on('aria-selected') || (el.getAttribute('aria-current') || 'false') !== 'false' ? ' selected' : '')
          + (on('aria-pressed') ? ' pressed' : '') + (on('aria-expanded') || (el.tagName === 'SUMMARY' && el.parentNode.open) ? ' open' : el.getAttribute('aria-expanded') === 'false' || el.tagName === 'SUMMARY' ? ' closed' : '') + (on('aria-invalid') ? ' invalid' : '') + (el === active ? ' focused' : '');
      };
      let active = doc.activeElement;
      while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
      const describe = (el, ref) => {
        const tag = el.tagName, role = el.getAttribute('role') || '', type = (el.type || '').toLowerCase();
        const f = flags(el);
        if (tag === 'SELECT') {
          const opts = [...el.options], sel = [...el.selectedOptions].map(o => o.label || o.text).join(', ');
          return `[${ref} select ${q(named(el) || el.title || el.name)} = ${q(sel)}: ${opts.slice(0, 40).map(o => clip(o.label || o.text, 40)).join(' | ')}${opts.length > 40 ? ` | … ${opts.length - 40} more` : ''}${f}]`;
        }
        if (type === 'checkbox' || type === 'radio' || ['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio'].includes(role)) {
          return `[${ref} ${role || type} ${q(named(el) || shown(el) || el.title || el.name || el.value)} ${el.checked || el.getAttribute('aria-checked') === 'true' ? 'on' : 'off'}${f}]`;
        }
        if (type === 'password') return `[${ref} password ${q(named(el) || el.placeholder)}${el.value ? ' filled' : ' empty'}, only the user types here]`;
        if (type === 'file') return `[${ref} file ${q(named(el))}${f}]`;
        if (tag === 'TEXTAREA' || (tag === 'INPUT' && !['button', 'submit', 'reset', 'image'].includes(type)) || el.isContentEditable || role === 'textbox' || (tag === 'INPUT' && role === 'combobox')) {
          const v = el.isContentEditable || el.value === undefined ? shown(el) : el.value;
          return `[${ref} ${type && !['text', 'textarea', 'select-one'].includes(type) ? type : 'input'} ${q(named(el) || el.placeholder || el.title || el.name || el.id)}${v ? ` = "${clip(v, 200)}"` : ' empty'}${f}]`;
        }
        if (tag === 'CANVAS') return `[${ref} canvas ${el.clientWidth}x${el.clientHeight}]`;
        const text = clip(shown(el), 120), label = named(el);
        const name = clip(label && text && !label.toLowerCase().includes(text.toLowerCase()) ? `${text} (${label})` : label || text || (tag === 'INPUT' ? el.value : '') || hint(el), 140);
        return `[${ref}${role && !['button', 'link'].includes(role) ? ' ' + role : ''}${name ? ' ' + name : ''}${f}]`;
      };
      const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'HEAD']);
      const walk = (node, inPre, inside, pointer) => {
        if (nodes++ > 25000) return;
        const tag = node.tagName;
        if (SKIP.has(tag) || node.inert) return;
        let st = null;
        try { st = win.getComputedStyle(node); } catch {}
        if (!st || st.display === 'none') return;
        const vis = st.visibility !== 'hidden', points = st.cursor === 'pointer';
        const control = vis && (node.matches(CONTROL_SEL) || (tag === 'A' && node.hasAttribute('href')) || (points && !pointer && !inside && tag !== 'LABEL' && tag !== 'BODY'));
        const block = BLOCK_TAGS.has(tag) || (st.display !== 'contents' && /^(block|flex|grid|table|list-item)/.test(st.display));
        const cell = tag === 'TD' || tag === 'TH';
        if (block && !cell && !inside) flush();
        if (control) {
          const r = node.getBoundingClientRect(), own = r.width > 0 && r.height > 0;
          if (own && !(tag === 'CANVAS' && (r.width < 20 || r.height < 20))) {
            const isLink = tag === 'A' && node.hasAttribute('href'), known = isLink || node.matches(CONTROL_SEL);
            const ref = refOf(node, isLink ? 'l' : 'c');
            pendingTags.push([node, ref]);
            if (!known) extra.push([node, r]);
            // Something clickable that holds other controls or a lot of text (a card, a draggable row): mark it, then show what is in it.
            const list = node.getAttribute('role') === 'listbox' && node.querySelector('[role="option"]'); // its options say it all
            const holder = list || !/^(SELECT|INPUT|TEXTAREA|CANVAS|BUTTON)$/.test(tag) && !node.isContentEditable && (node.querySelector(CONTROL_SEL + ', a[href]') || shown(node).length > 120);
            if (!holder) { add(' ' + describe(node, ref) + ' ', node); if (block && !inside && !cell) flush(); return; }
            if (!list) add(` [${ref}${flags(node)}] `, node);
          }
        }
        if (/^H[1-6]$/.test(tag) || node.getAttribute('role') === 'heading') add('# ', node);
        else if (tag === 'LI' && !inside) add('- ', node);
        else if (cell) add(' | ', node);
        else if (tag === 'IMG' && vis && node.alt) add(` (${clip(node.alt, 60)}) `, node);
        else if (tag === 'BR') { if (!inside) flush(); return; }
        const pre = inPre || (typeof st.whiteSpace === 'string' && st.whiteSpace.startsWith('pre') && tag !== 'BODY');
        const kids = node.shadowRoot ? node.shadowRoot.childNodes : tag === 'SLOT' && node.assignedNodes().length ? node.assignedNodes() : node.childNodes;
        for (const child of kids) {
          if (tag === 'DETAILS' && !node.open && child.tagName !== 'SUMMARY') continue;
          if (child.nodeType === 3) {
            if (!vis || !child.data.trim()) { if (child.data) cur += cur ? ' ' : ''; continue; }
            if (pre && child.data.includes('\n')) for (const part of child.data.split('\n')) { add(part, node); flush(); }
            else add(child.data.replace(/\s+/g, ' ').slice(0, 1500), node);
          } else if (child.nodeType === 1) walk(child, pre, inside, points);
        }
        if (block && !cell && !inside) flush();
      };
      // A dialog that blocks the page is all there is to act on.
      const dialogs = roots.flatMap(r => [...r.querySelectorAll('dialog[open], [aria-modal="true"]')]).filter(el => (el.tagName !== 'DIALOG' || el.getAttribute('aria-modal') === 'true' || el.matches(':modal')) && visibleRect(el));
      const top = options.whole === true ? null : dialogs[dialogs.length - 1];
      if (root) walk(top || root, false, false, false);
      flush();
      let picked = lines.map((_, i) => i), hidden = 0, found;
      if (typeof options.find === 'string' && options.find.trim()) {
        const words = options.find.toLowerCase().split(/\s+/).filter(Boolean),
          low = lines.map(([t]) => t.toLowerCase()), hit = low.map((s, i) => { const near = low.slice(Math.max(0, i - 2), i + 3).join('\n'); return words.some(w => s.includes(w)) && words.every(w => near.includes(w)); });
        found = hit.filter(Boolean).length;
        picked = picked.filter(i => hit.slice(Math.max(0, i - 2), i + 3).includes(true));
      }
      if (picked.reduce((n, i) => n + lines[i][0].length + 1, 0) > cap) {
        // Too long: what is on the screen and nearest to it.
        const far = picked.map(i => { const r = lines[i][1]?.getBoundingClientRect(); return [i, !r ? 1e9 : r.bottom < 0 ? -r.bottom * 1.5 : r.top > vh ? r.top - vh : 0]; }).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
        const keep = new Set(); let left = cap;
        for (const [i] of far) { left -= lines[i][0].length + 1; if (left < 0) break; keep.add(i); }
        hidden = picked.length - keep.size;
        picked = picked.filter(i => keep.has(i));
      }
      const out = []; let prev = -1;
      for (const i of picked) { if (i !== prev + 1) out.push(`… ${i - prev - 1} lines not shown`); out.push(lines[i][0]); prev = i; }
      if (lines.length && prev < lines.length - 1) out.push(`… ${lines.length - 1 - prev} lines not shown`);
      return { text: (top ? '== a dialog is open; the page behind it is blocked ==\n' : '') + out.join('\n'), hidden, extra, found };
    };
    const outline = options.outline === true ? outlineOf(textHost, maxChars) : null;
    if (outline && maxControls) controlSet.items.push(...outline.extra);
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
    if (outline) {
      const sigs = win.__tvSigs || (win.__tvSigs = new Map()), seen = new Map();
      for (const s of sigs.values()) s.last = false;
      for (const [ref, el] of refs) { const sig = sigOf(el); seen.set(sig, (seen.get(sig) || 0) + 1); sigs.delete(ref); sigs.set(ref, { sig, el: new win.WeakRef(el), last: true }); }
      for (const s of sigs.values()) if (s.last) s.only = seen.get(s.sig) === 1;
      for (const ref of sigs.keys()) { if (sigs.size <= 3000) break; sigs.delete(ref); }
    }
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
      ...(outline ? { outline: outline.text, ...(outline.hidden ? { hiddenLines: outline.hidden } : {}), ...(outline.found !== undefined ? { found: outline.found } : {}) } : {}),
      links, linksTruncated: linkSet.truncated,
      controls, controlsTruncated: controlSet.truncated,
      limitations: 'Main document and open shadow DOM; nested frames, closed shadow DOM, canvas and images may contain additional content.'
    };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = snapshotBrowserPage;
  else globalThis.snapshotBrowserPage = snapshotBrowserPage;
})();
