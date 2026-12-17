// Shared e2e act for iframe documents and Electron guests. Executed in the
// page in two phases: 'resolve' scrolls the target into view and reports its
// viewport point (the host animates the AI cursor there), then 'perform'
// re-resolves and dispatches the action. Self-contained: app.js serializes
// actOnBrowserPage via toString(), so no outer references are allowed.
(function () {
  async function actOnBrowserPage(doc, act = {}) {
    const win = doc.defaultView;
    const action = act.action;
    const target = act.target || {};
    const frame = () => new Promise(resolve => win.requestAnimationFrame(() => resolve()));
    const visible = el => {
      try {
        const style = win.getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && el.getClientRects().length > 0;
      } catch { return false; }
    };
    const clean = text => String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const labelOf = el => {
      const own = clean(el.getAttribute?.('aria-label') || el.labels?.[0]?.innerText || el.getAttribute?.('placeholder') || el.title || el.innerText || '');
      if (own) return own;
      return el.type === 'password' || el.type === 'file' ? '' : clean(el.value || '');
    };
    const INTERACTIVE = 'a[href],button,input,textarea,select,[role="button"],[role="link"],[contenteditable="true"]';
    function pick(candidates, textOf, needle) {
      const n = needle.toLowerCase();
      let loose = null;
      for (const el of candidates) {
        const text = textOf(el).toLowerCase();
        if (!text) continue;
        if (text === n) return el;
        if (!loose && text.includes(n)) loose = el;
      }
      return loose;
    }
    function resolveTarget() {
      if (target.ref) {
        if (!/^[a-z]\d+$/.test(target.ref)) return { error: `Invalid ref "${target.ref}"; use a ref from a browser read (e.g. "c0", "l2")` };
        const el = doc.querySelector(`[data-tv-ref="${target.ref}"]`);
        return el && visible(el) ? { el } : { error: `No visible element with ref ${target.ref}; read the pane again for fresh refs` };
      }
      if (target.selector) {
        let el = null;
        try { el = doc.querySelector(target.selector); } catch { return { error: `Invalid selector "${String(target.selector).slice(0, 80)}"` }; }
        return el && visible(el) ? { el } : { error: `Selector matched no visible element: ${String(target.selector).slice(0, 80)}` };
      }
      if (target.text) {
        const textOf = el => clean(el.innerText || el.value || el.getAttribute?.('aria-label') || '');
        const el = pick([...doc.querySelectorAll(INTERACTIVE)].filter(visible), textOf, String(target.text))
          || pick([...doc.querySelectorAll('body *')].slice(0, 10000).filter(el => visible(el) && clean(el.textContent).length <= 160), el => clean(el.textContent), String(target.text));
        return el ? { el } : { error: `No visible element containing text "${String(target.text).slice(0, 80)}"` };
      }
      if (target.label) {
        const el = pick([...doc.querySelectorAll(INTERACTIVE)].filter(visible), labelOf, String(target.label));
        return el ? { el } : { error: `No visible control labelled "${String(target.label).slice(0, 80)}"` };
      }
      if (Number.isFinite(target.x) && Number.isFinite(target.y)) return { point: { x: target.x, y: target.y } };
      return {};
    }
    async function bringIntoView(el, force = false) {
      const r = el.getBoundingClientRect();
      const inView = r.bottom > 0 && r.right > 0 && r.top < win.innerHeight && r.left < win.innerWidth;
      if (force || !inView) {
        el.scrollIntoView({ block: 'center', inline: 'center' });
        await frame(); await frame();
      }
    }
    function measure(el) {
      const r = el.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(win.innerWidth, r.left + r.width / 2)),
        y: Math.max(0, Math.min(win.innerHeight, r.top + r.height / 2)),
        rect: { x: r.x, y: r.y, width: r.width, height: r.height },
        viewport: { w: win.innerWidth, h: win.innerHeight },
        tag: el.tagName.toLowerCase(), inputType: el.type || '', label: labelOf(el),
      };
    }
    const mouse = (el, type, x, y) => el.dispatchEvent(new win.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
    const pressKey = (el, key) => {
      const code = { ' ': 'Space', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown' }[key]
        || (key.length === 1 ? `Key${key.toUpperCase()}` : key);
      const init = { key, code, bubbles: true, cancelable: true };
      el.dispatchEvent(new win.KeyboardEvent('keydown', init));
      if (key.length === 1 || key === 'Enter') el.dispatchEvent(new win.KeyboardEvent('keypress', init));
      el.dispatchEvent(new win.KeyboardEvent('keyup', init));
    };
    const state = () => ({ url: doc.location.href, title: doc.title });

    if (act.phase === 'resolve') {
      const { el, point, error } = resolveTarget();
      if (error) return { found: false, reason: error, ...state() };
      if (el) {
        await bringIntoView(el);
        return { found: true, ...measure(el), ...state() };
      }
      const at = point || { x: win.innerWidth / 2, y: win.innerHeight / 2 };
      return { found: true, x: at.x, y: at.y, rect: null, viewport: { w: win.innerWidth, h: win.innerHeight }, tag: '', label: '', ...state() };
    }

    // phase === 'perform'
    const { el, point, error } = resolveTarget();
    if (error) return { acted: false, reason: error, ...state() };
    if (el) await bringIntoView(el, action === 'scroll');
    const at = el ? measure(el) : null;
    const x = at?.x ?? point?.x ?? win.innerWidth / 2;
    const y = at?.y ?? point?.y ?? win.innerHeight / 2;

    if (action === 'click' || action === 'hover') {
      const aim = el || doc.elementFromPoint(x, y);
      if (!aim) return { acted: false, reason: 'No element at the target point', ...state() };
      for (const type of ['mouseover', 'mousemove']) mouse(aim, type, x, y);
      if (action === 'click') {
        for (const type of ['mousedown', 'mouseup', 'click']) mouse(aim, type, x, y);
      }
      return { acted: true, ...(at || {}), ...state() };
    }
    if (action === 'type') {
      if (!el) return { acted: false, reason: 'Type needs an element target (selector, text, label or ref)', ...state() };
      const editable = el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['password', 'file', 'checkbox', 'radio', 'hidden', 'submit', 'button', 'reset', 'image', 'range', 'color'].includes(el.type));
      if (el.type === 'password') return { acted: false, reason: 'Refusing to type into a password field; the user types credentials themselves', ...state() };
      if (!editable) return { acted: false, reason: `Target <${el.tagName.toLowerCase()}> is not a text field`, ...state() };
      el.focus();
      const text = String(act.text || '');
      if (el.isContentEditable) {
        doc.execCommand?.('selectAll', false, null);
        if (!doc.execCommand?.('insertText', false, text)) {
          el.textContent = act.clear === false ? el.textContent + text : text;
          el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        }
      } else {
        const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
        const setValue = value => Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
        if (act.clear !== false) setValue('');
        for (const ch of text) {
          setValue(el.value + ch);
          el.dispatchEvent(new win.InputEvent('input', { bubbles: true, inputType: 'insertText', data: ch }));
        }
        el.dispatchEvent(new win.Event('change', { bubbles: true }));
      }
      if (act.submit) pressKey(el, 'Enter');
      return { acted: true, valueLength: el.isContentEditable ? el.textContent.length : el.value.length, ...state() };
    }
    if (action === 'press') {
      const aim = el || doc.activeElement || doc.body;
      aim.focus?.();
      pressKey(aim, String(act.key));
      return { acted: true, ...state() };
    }
    if (action === 'scroll') {
      if (el) await bringIntoView(el);
      else win.scrollBy({ left: act.dx || 0, top: act.dy ?? Math.round(win.innerHeight * 0.9), behavior: 'smooth' });
      return { acted: true, scrollX: win.scrollX, scrollY: win.scrollY, ...state() };
    }
    return { acted: false, reason: `Unknown action ${action}`, ...state() };
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = actOnBrowserPage;
  else globalThis.actOnBrowserPage = actOnBrowserPage;
})();
