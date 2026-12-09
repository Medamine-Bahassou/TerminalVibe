// OpenUI renderer for chat replies (https://github.com/thesysdev/openui). An agent answers with an ```openui fence
// holding an OpenUI Lang program; OpenUIView.mount draws it with OpenUI's own React component library
// (@openuidev/react-ui openuiChatLibrary + its CSS). Bundled by scripts/build-openui.js into vendor/openui.min.js
// (global OpenUIView) and vendor/openui.css. Buttons hand @ToAssistant / @OpenUrl to opts.onAction / opts.openUrl.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { Renderer } from '@openuidev/react-lang';
import { ThemeProvider, defaultDarkTheme } from '@openuidev/react-ui';
import { library, isProgram, answer, sources, galleries, str } from './openui-core.mjs';
import '@openuidev/react-ui/layered/styles/index.css'; // @layer openui: workspace.css can step back into it

// The app's tokens on OpenUI's theme (portaled popovers read them too: they're set on body).
const tokens = {
  background: 'transparent', popoverBackground: 'var(--bg)', foreground: 'var(--ui-surface)',
  textNeutralPrimary: 'var(--fg)', textNeutralSecondary: 'var(--muted-text)', textNeutralTertiary: 'var(--dim-text)',
  textNeutralLink: 'var(--accent)', borderDefault: 'var(--ui-line)', borderInteractive: 'var(--border)',
  interactiveAccentDefault: 'var(--accent)', interactiveAccentHover: 'color-mix(in srgb,var(--accent) 85%,#fff)',
  interactiveAccentPressed: 'var(--accent)', textAccentPrimary: '#0d1017', textDangerPrimary: 'var(--ui-error)',
  textSuccessPrimary: 'var(--ui-success)', fontBody: 'var(--ui-font)', fontHeading: 'var(--ui-font)', fontLabel: 'var(--ui-font)',
  fontNumbers: 'var(--ui-font)', fontCode: 'var(--mono-font)', fontWeightMedium: '500', fontVariationRegular: 'normal',
  fontVariationMedium: 'normal', ...typeScale(),
  interactiveDestructiveAccentDefault: 'var(--ui-error)', interactiveDestructiveAccentHover: 'color-mix(in srgb,var(--ui-error) 85%,#fff)',
  interactiveDestructiveAccentPressed: 'var(--ui-error)', interactiveDestructiveAccentDisabled: 'color-mix(in srgb,var(--ui-error) 40%,transparent)',
  interactiveDestructiveDefault: 'color-mix(in srgb,var(--ui-error) 2%,transparent)', interactiveDestructiveHover: 'color-mix(in srgb,var(--ui-error) 8%,transparent)',
  interactiveDestructivePressed: 'color-mix(in srgb,var(--ui-error) 10%,transparent)',
};
// OpenUI's text styles are whole `font` values ("400 16px/1.5 Inter") with tight letter-spacing: rewrite each onto the
// app's scale (Geist, 13px body, 12px secondary, 14-15px headings, weights 400/500/600, no letter-spacing).
function typeScale() {
  const SIZE = { 10: 11, 12: 11.5, 14: 12, 16: 13, 18: 14, 20: 15, 24: 15, 28: 16, 32: 18, 36: 20 };
  const out = {};
  for (const [k, v] of Object.entries(defaultDarkTheme)) {
    if (/LetterSpacing$|^letterSpacing/.test(k)) { out[k] = 'normal'; continue; }
    const m = /^text(Body|Heading|Label|Numbers|Code)/.test(k) && String(v).match(/^(\d+) (\d+)px\/([\d.]+) /);
    if (!m) continue;
    const w = +m[1] < 450 ? 400 : +m[1] < 600 ? 500 : 600;
    out[k] = `${w} ${SIZE[m[2]] ?? m[2]}px/${m[3]} ${k.startsWith('textCode') ? 'var(--mono-font)' : 'var(--ui-font)'}`;
  }
  return out;
}
// Light or dark from the app's background (themes can change it at runtime; each mount reads it).
const mode = () => {
  const [r, g, b] = (getComputedStyle(document.body).backgroundColor.match(/\d+/g) || [0, 0, 0]).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140 ? 'light' : 'dark';
};

// The runtime's form state ({form: {field: {value}}}) as plain {field: value}.
const values = (state, form) => Object.fromEntries(Object.entries((form && state?.[form]) || {}).map(([k, v]) => [k, v?.value ?? v]));

const blocks = new WeakMap();
function draw(b) {
  const { src, opts, locked } = b;
  // Synchronous: the reply's Sources button and the chat's caches read the block's DOM right after mount.
  flushSync(() => b.root.render(
    <ThemeProvider mode={mode()} lightTheme={tokens} darkTheme={tokens}>
      <Renderer response={String(src)} library={library} isStreaming={locked} onAction={ev => {
        if (b.locked && ev.formName) return; // an answered form; plain buttons and follow-ups keep working
        if (ev.type === 'open_url') return opts.openUrl?.(str(ev.params?.url));
        if (ev.type !== 'continue_conversation') return;
        opts.onAction?.({ message: ev.humanFriendlyMessage, form: ev.formName || null, values: values(ev.formState, ev.formName), context: ev.params?.context });
        if (ev.formName) lock(b.el); // a submitted form is answered (a row of buttons alone stays usable)
      }} />
    </ThemeProvider>));
}

// Pictures the agent didn't link: an <img> without src is searched for by its alt, and a local path is read through
// the app (opts.searchImage / opts.loadImage, desktop only). Images that never load stay hidden, not a broken box.
const LOCAL = /^(file:\/\/|\/|~[\\/]|[A-Za-z]:[\\/]|\.{1,2}\/)/;
function fixImages(el, opts) {
  for (const img of el.querySelectorAll('img:not([data-tv])')) {
    img.dataset.tv = '1';
    img.addEventListener('error', () => img.closest('.oui-block') && (img.style.visibility = 'hidden'));
    const src = img.getAttribute('src') || '';
    const get = !src ? img.alt && opts.searchImage?.(img.alt) : LOCAL.test(src) || /^[^:]+\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(src) ? opts.loadImage?.(src) : null;
    get?.then?.(url => { if (url) img.src = url; });
  }
}

// Pictures open in the app's own viewer (opts.openImage), not OpenUI's "All Photos" modal: a click on a gallery tile
// pages through that whole gallery; any other picture pages through the block's shown pictures. Small thumbnails
// (image-text rows) and pictures inside clickable cards keep OpenUI's behavior.
const ZOOM = '.openui-gallery__image img, img.openui-image, img.openui-image-block-image, img.openui-image-text-large__image';
function zoomImage(e, el, b) {
  const img = e.target.closest?.('.openui-gallery__image')?.querySelector('img') || e.target.closest?.('img');
  if (!img?.matches(ZOOM) || !b.opts.openImage || img.closest('button, a, [role="button"]')) return;
  e.preventDefault(); e.stopPropagation();
  const tile = img.closest('.openui-gallery');
  if (tile) {
    const list = galleries(b.src)[[...el.querySelectorAll('.openui-gallery')].indexOf(tile)] || [];
    const i = list.findIndex(x => x.src === img.getAttribute('src'));
    if (list.length) return b.opts.openImage(list, Math.max(0, i));
  }
  const shown = [...el.querySelectorAll(ZOOM)].filter(m => m.naturalWidth && !m.closest('button, a, [role="button"]'));
  b.opts.openImage(shown.map(m => ({ src: m.currentSrc || m.src, label: m.alt })), Math.max(0, shown.indexOf(img)));
}

// EditableTable: OpenUI's first click on a select / date cell only selects the cell, so its menu took two clicks. When a
// real click on a cell's trigger leaves it closed, open it right away (skipped when a menu was already open: that click
// closes it).
let menuWasOpen = false;
const openMenu = () => !!document.querySelector('[role="listbox"], [data-radix-popper-content-wrapper], .openui-date-picker-renderer-floating-input-container:not([class*="not-open"])');
function cellTrigger(e) {
  if (!e.isTrusted || menuWasOpen || !e.target.closest?.('.openui-editable-table-cell-base')) return;
  const { clientX: x, clientY: y } = e;
  setTimeout(() => {
    // The cell re-renders on selection, so find it again at the click point; its trigger may not be hit-testable yet.
    const cell = document.elementFromPoint(x, y)?.closest('.openui-editable-table-cell-base');
    if (!cell || openMenu()) return;
    const date = cell.querySelector('.openui-date-picker-renderer-floating-input-container-not-open'); // a div, opened by click
    if (date) return date.click();
    const t = cell.querySelector('[role="combobox"], button[aria-haspopup], button[aria-expanded]');
    if (!t || t.disabled || t.getAttribute('aria-expanded') === 'true') return;
    t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', clientX: x, clientY: y }));
    if (!openMenu()) t.click(); // popover triggers (dates) open on click; selects already opened on pointerdown
  }, 0);
}

// EditableTable select cells show their value as a Notion-style chip: each option gets a stable tone from its text
// (workspace.css maps tones to the theme's ANSI colors), so the same status always has the same color.
// Its menu (a popover on body) shows each option as the same chip, so the colors match before you pick.
function toneChips(root, sel = '.openui-editable-table-select-trigger') {
  for (const t of root.querySelectorAll(sel)) {
    const v = t.textContent.trim();
    let h = 0x811c9dc5; // FNV-1a: short words ("Open", "Done") still spread across tones
    for (const c of v) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
    const tone = v ? String(h % 6) : '';
    if (t.dataset.tone !== tone) t.dataset.tone = tone;
  }
}
// Menus mount as new children of body: tone a table menu's items when it appears (childList only, not the subtree).
new MutationObserver(recs => {
  for (const r of recs) for (const n of r.addedNodes)
    if (n.nodeType === 1 && n.querySelector?.('.openui-editable-table-select-item')) toneChips(n, '.openui-editable-table-select-item');
}).observe(document.body, { childList: true });

// One ```openui block: its own React root and runtime.
function mount(src, opts = {}) {
  const el = document.createElement('div'), host = document.createElement('div');
  el.className = 'oui-block';
  el.append(host);
  // The Card's sources as hidden links: the reply's Sources button collects every link in the reply.
  const list = sources(src);
  if (list.length) {
    const box = document.createElement('div');
    box.className = 'oui-sources';
    box.append(...list.map(s => Object.assign(document.createElement('a'), { href: s.url, textContent: s.title || s.sourceName || s.url })));
    el.append(box);
  }
  const b = { el, src, opts, locked: false, root: createRoot(host) };
  el.addEventListener('click', e => zoomImage(e, el, b), true); // capture: before React's handlers on the root
  el.addEventListener('pointerdown', () => { menuWasOpen = openMenu(); }, true);
  el.addEventListener('click', cellTrigger, true); // capture: OpenUI's date input stops the click's propagation
  blocks.set(el, b);
  draw(b);
  const touch = () => { fixImages(el, opts); toneChips(el); };
  touch(); // the first render is synchronous, before the observer
  new MutationObserver(touch).observe(el, { childList: true, subtree: true });
  return el;
}

// A submitted form (or one whose turn has passed): OpenUI disables its inputs (streaming mode), still showing the answers.
// Blocks without form fields never lock: their buttons, tabs, charts and follow-ups stay live.
function lock(el) {
  const b = blocks.get(el);
  if (!b || b.locked || !el.querySelector('form, input, textarea, select, [role="radiogroup"], [role="checkbox"], [role="switch"], [role="slider"], [role="combobox"]')) return;
  b.locked = true;
  el.classList.add('oui-locked');
  draw(b);
}

window.OpenUIView = { isProgram, mount, lock, answer };
