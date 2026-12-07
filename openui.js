// OpenUI renderer for chat replies (https://github.com/thesysdev/openui). An agent answers with an ```openui fence
// holding an OpenUI Lang program; OpenUIView.mount runs it through OpenUI's own runtime (vendor/openui.min.js: lang-core
// parser, evaluator, form store and actions) with our component library (openui-lib.mjs) and draws the tree as DOM.
// Buttons hand @ToAssistant / @OpenUrl to opts.onAction / opts.openUrl.
(() => {
  const O = window.OpenUI;
  let parser;
  const parse = src => { try { return (parser ||= O.createParser(O.library.toJSONSchema(), O.library.root)).parse(String(src)); } catch { return null; } };
  // A fence holds UI when it parses to a root component.
  const isProgram = src => !!parse(src)?.root;

  const h = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; };
  const icon = name => { const i = h('i', `ph ${name}`); i.setAttribute('aria-hidden', 'true'); return i; };
  const isEl = v => v && typeof v === 'object' && v.type === 'element';
  const str = v => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const md = (ctx, cls, text) => { const d = h('div', cls); if (ctx.opts.markdown) d.innerHTML = ctx.opts.markdown(str(text)); else d.textContent = str(text); return d; };
  const kids = (list, ctx) => (Array.isArray(list) ? list : [list]).filter(isEl).map(n => build(n, ctx));
  function build(node, ctx) {
    const make = C[node.typeName];
    try { return make ? make(node.props || {}, ctx) : document.createTextNode(''); }
    catch (e) { console.warn('[openui]', node.typeName, e); return document.createTextNode(''); } // one bad component, not a blank block
  }

  const safeUrl = u => /^(https?:|data:(image|video|audio)\/)/i.test(u) ? u : '';
  // Images stay hidden until fully downloaded and decoded, then fade in (never painted chunk by chunk).
  const fadeIn = (img, done) => {
    img.classList.add('oui-fade');
    img.addEventListener('load', () => img.decode().catch(() => {}).then(() => { img.classList.add('loaded'); done?.(); }));
    return img;
  };
  const brokenImage = alt => { const el = h('div', 'oui-img-failed'); el.append(icon('ph-image-broken'), h('span', '', alt ? `Image unavailable: ${alt}` : 'Image unavailable')); return el; };
  // A local image: absolute, file://, or relative to the chat's folder (resolved by the app).
  const isLocal = u => /^(file:\/\/|\/|~[\\/]|[A-Za-z]:[\\/]|\.{1,2}\/)/.test(u) || /^[^:]+\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(u);
  const openShown = (ctx, scope, sel, img) => {
    const shown = [...scope.querySelectorAll(sel)].filter(m => m.naturalWidth);
    ctx.opts.openImage?.(shown.map(m => ({ src: m.currentSrc || m.src, label: m.alt })), Math.max(0, shown.indexOf(img)));
  };

  // ── Forms: values live in the runtime's store (view.setFieldValue), validated with lang-core's rules. ──
  // A field registers with its Form ({label, check, text}) for submit-time validation and the sent answers.
  function field(ctx, p, type, toText = str) {
    const rules = O.parseStructuredRules(p.rules), { view, formName } = ctx, slot = ctx.slot || {};
    const get = () => view.getFieldValue(formName, p.name);
    const check = () => { const e = rules.length ? O.validate(get(), rules) : undefined; slot.error?.(e); return !e; };
    let touched = false;
    ctx.form?.fields.push({ name: p.name, label: slot.label || p.label || p.name, check: () => { touched = true; return check(); }, text: () => toText(get()) });
    return {
      get,
      set: v => { view.setFieldValue(formName, type, p.name, v, false); if (touched) check(); },
      blur: () => { touched = true; check(); },
      seed: v => { if (v !== undefined && get() === undefined) view.setFieldValue(formName, type, p.name, v, false); },
    };
  }
  const optLabel = (items, v) => (items || []).find(i => i?.props?.value === v)?.props?.label ?? str(v);

  const C = {
    Card(p, ctx) {
      const el = h('div', 'oui-card');
      el.append(...kids(p.children, ctx));
      const src = (p.sources || []).filter(s => s && safeUrl(s.url || ''));
      if (src.length) {
        const row = h('div', 'oui-sources');
        row.append(h('span', 'oui-sources-label', 'Sources'), ...src.map(s => {
          const a = h('a', 'oui-link', s.title || s.sourceName || s.url);
          a.href = s.url; a.addEventListener('click', e => { e.preventDefault(); ctx.opts.openUrl?.(s.url); });
          return a;
        }));
        el.append(row);
      }
      return el;
    },
    CardHeader(p) {
      const el = h('div', 'oui-header');
      if (p.title) el.append(h('div', 'oui-title', p.title));
      if (p.subtitle) el.append(h('div', 'oui-subtitle', p.subtitle));
      return el;
    },
    TextContent: (p, ctx) => md(ctx, `oui-text oui-text-${p.size || 'default'}`, p.text),
    Callout(p, ctx) {
      const v = ['info', 'warning', 'error', 'success'].includes(p.variant) ? p.variant : 'neutral';
      const el = h('div', `oui-callout oui-callout-${v}`), body = h('div', 'oui-callout-body');
      el.role = v === 'error' || v === 'warning' ? 'alert' : 'status';
      body.append(h('div', 'oui-callout-title', p.title));
      if (p.description) body.append(md(ctx, 'oui-text oui-callout-desc', p.description));
      el.append(icon(v === 'success' ? 'ph-check-circle' : v === 'error' || v === 'warning' ? 'ph-warning-circle' : 'ph-info'), body);
      return el;
    },
    // https / data: load directly; a local file through opts.loadImage (the app reads it); no src: the app's image
    // search for alt (TerminalVibe extension).
    Image(p, ctx) {
      const img = fadeIn(h('img', 'oui-image oui-zoomable')), u = str(p.src);
      img.alt = str(p.alt); img.referrerPolicy = 'no-referrer'; img.loading = 'lazy'; img.decoding = 'async';
      if (safeUrl(u)) img.src = u;
      else if (u && isLocal(u)) ctx.opts.loadImage?.(u.replace(/^file:\/\//i, '')).then(s => { if (s) img.src = s; });
      else if (!u && p.alt) ctx.opts.searchImage?.(str(p.alt)).then(s => { if (safeUrl(s || '')) img.src = s; });
      img.addEventListener('click', () => { if (img.naturalWidth) openShown(ctx, img.closest('.oui-block') || img.parentElement, 'img.oui-zoomable', img); });
      img.addEventListener('error', () => { if (img.getAttribute('src')) img.replaceWith(brokenImage(img.alt)); }); // a dead URL: a quiet placeholder
      return img;
    },
    // A mosaic of up to 5 tiles (one large, the rest small, "+N" on the last); a click opens them all in the viewer.
    ImageGallery(p, ctx) {
      const el = h('div', 'oui-gallery'), failed = new Set();
      const list = (p.images || []).map(x => ({ src: str(x?.src), label: str(x?.alt || x?.details) })).filter(x => safeUrl(x.src));
      const count = () => { el.dataset.count = String(Math.min(5, list.length - failed.size)); };
      el.append(...list.slice(0, 5).map((x, i) => {
        const tile = h('button', 'oui-gallery-tile'), img = fadeIn(h('img'));
        tile.type = 'button'; tile.title = x.label; tile.setAttribute('aria-label', x.label || `Image ${i + 1}`);
        img.src = x.src; img.alt = x.label; img.referrerPolicy = 'no-referrer'; img.loading = 'lazy'; img.decoding = 'async';
        img.addEventListener('error', () => { failed.add(x); tile.remove(); count(); el.hidden = failed.size === list.length; });
        tile.append(img);
        if (i === 4 && list.length > 5) tile.append(h('span', 'oui-gallery-more', `+${list.length - 5}`));
        tile.addEventListener('click', () => { const ok = list.filter(y => !failed.has(y)); ctx.opts.openImage?.(ok, Math.max(0, ok.indexOf(x))); });
        return tile;
      }));
      count();
      return el;
    },
    CodeBlock(p, ctx) {
      const pre = h('pre', 'thr-code oui-code'), code = h('code', 'hljs');
      pre.dataset.lang = str(p.language);
      if (ctx.opts.highlight) code.innerHTML = ctx.opts.highlight(str(p.codeString), str(p.language)); else code.textContent = str(p.codeString);
      pre.append(code);
      return pre;
    },
    Separator() { const el = h('div', 'oui-divider'); el.role = 'separator'; return el; },
    TagBlock(p) { const el = h('div', 'oui-tags'); el.append(...(p.tags || []).map(t => h('span', 'oui-tag', str(t)))); return el; },

    // Column-oriented: each Col holds its own data array; numbers right-align in tabular figures.
    Table(p) {
      const cols = (p.columns || []).filter(isEl).map(c => ({ label: str(c.props.label), data: Array.isArray(c.props.data) ? c.props.data : [], type: c.props.type }));
      const isNum = (v, c) => c.type === 'number' || (c.type !== 'string' && (typeof v === 'number' || /^[-+]?[$€£¥₹]?[\d,.]+[%KMBT]?$/.test(str(v).trim())));
      const el = h('div', 'thr-table-wrap oui-table'), scroll = h('div', 'thr-table-scroll'), t = h('table', 'thr-table');
      const thead = h('thead'), tbody = h('tbody'), head = h('tr'), n = Math.max(0, ...cols.map(c => c.data.length));
      head.append(...cols.map(c => { const th = h('th', '', c.label); if (isNum(c.data[0], c)) th.style.textAlign = 'right'; return th; }));
      thead.append(head);
      for (let i = 0; i < n; i++) {
        const tr = h('tr');
        tr.append(...cols.map(c => { const td = h('td', '', str(c.data[i])); if (isNum(c.data[i], c)) td.style.textAlign = 'right'; return td; }));
        tbody.append(tr);
      }
      t.append(thead, tbody); scroll.append(t); el.append(scroll);
      return el;
    },
    BarChart: (p, ctx) => chart({ type: 'bar', stacked: p.variant === 'stacked', labels: p.labels, series: seriesOf(p), height: p.height }, ctx),
    LineChart: (p, ctx) => chart({ type: 'line', labels: p.labels, series: seriesOf(p), height: p.height }, ctx),
    AreaChart: (p, ctx) => chart({ type: 'area', stacked: p.variant === 'stacked', labels: p.labels, series: seriesOf(p), height: p.height }, ctx),
    PieChart: (p, ctx) => chart({ type: p.variant === 'donut' ? 'donut' : 'pie', labels: p.labels, series: [{ name: '', values: p.values || [] }] }, ctx),

    // ── Forms ──
    Form(p, ctx) {
      const el = h('div', 'oui-form'), form = { fields: [] }, inner = { ...ctx, formName: str(p.name) || 'form', form };
      el.append(...kids(p.fields, inner));
      if (isEl(p.buttons)) el.append(build(p.buttons, inner));
      ctx.block.forms.set(inner.formName, form);
      return el;
    },
    FormControl(p, ctx) {
      const el = h('div', 'oui-field'), lab = h('label', 'oui-label', p.label), err = h('span', 'oui-error');
      err.hidden = true;
      const slot = { label: str(p.label), error: e => {
        err.textContent = e || ''; err.hidden = !e; el.classList.toggle('invalid', !!e);
        el.querySelectorAll('input, textarea, select').forEach(c => c.setAttribute('aria-invalid', String(!!e))); // red edge: the shared input rule
      } };
      const control = isEl(p.input) ? build(p.input, { ...ctx, slot }) : '';
      // A single text control gets the label's click; groups label themselves.
      if (control.matches?.('input, textarea, select')) { control.id = `oui-${++uid}`; lab.htmlFor = control.id; }
      el.append(lab, control);
      if (p.hint) el.append(h('span', 'oui-hint', p.hint));
      el.append(err);
      return el;
    },
    Input(p, ctx) {
      const inp = h('input', 'oui-input'), f = field(ctx, p, 'Input', v => p.type === 'password' && v ? '••••••' : str(v));
      inp.type = ['email', 'password', 'number', 'url'].includes(p.type) ? p.type : 'text';
      inp.placeholder = str(p.placeholder); inp.name = str(p.name); inp.value = str(f.get());
      inp.addEventListener('input', () => f.set(inp.type === 'number' && inp.value !== '' ? Number(inp.value) : inp.value));
      inp.addEventListener('blur', f.blur);
      return inp;
    },
    TextArea(p, ctx) {
      const inp = h('textarea', 'oui-input'), f = field(ctx, p, 'TextArea');
      inp.rows = Number(p.rows) || 3; inp.placeholder = str(p.placeholder); inp.name = str(p.name); inp.value = str(f.get());
      inp.addEventListener('input', () => f.set(inp.value));
      inp.addEventListener('blur', f.blur);
      return inp;
    },
    Select(p, ctx) {
      const sel = h('select', 'oui-input oui-select'), f = field(ctx, p, 'Select', v => optLabel(p.items, v));
      const none = h('option', '', p.placeholder || 'Select…');
      none.value = ''; none.disabled = true;
      sel.append(none, ...(p.items || []).filter(isEl).map(i => { const o = h('option', '', str(i.props.label)); o.value = str(i.props.value); return o; }));
      sel.value = str(f.get());
      sel.addEventListener('change', () => { f.set(sel.value); f.blur(); });
      return sel;
    },
    DatePicker(p, ctx) {
      const range = p.mode === 'range', f = field(ctx, p, 'DatePicker', v => range ? [v?.from, v?.to].filter(Boolean).join(' – ') : str(v));
      const one = () => { const i = h('input', 'oui-input'); i.type = 'date'; return i; };
      if (!range) {
        const inp = one();
        inp.value = str(f.get());
        inp.addEventListener('change', () => { f.set(inp.value); f.blur(); });
        return inp;
      }
      const row = h('div', 'oui-range'), a = one(), b = one(), cur = f.get() || {};
      a.value = str(cur.from); b.value = str(cur.to); a.setAttribute('aria-label', 'From'); b.setAttribute('aria-label', 'To');
      const write = () => { f.set(a.value || b.value ? { from: a.value, to: b.value } : undefined); f.blur(); };
      a.addEventListener('change', write); b.addEventListener('change', write);
      row.append(a, h('span', 'oui-range-sep', '–'), b);
      return row;
    },
    Slider(p, ctx) {
      const row = h('div', 'oui-slider-row'), r = h('input', 'oui-slider'), out = h('span', 'oui-slider-value');
      const min = Number(p.min ?? 0), max = Number(p.max ?? 100), f = field(ctx, p, 'Slider', v => str([v].flat()[0]));
      r.type = 'range'; r.min = min; r.max = max; r.step = p.step ?? (p.variant === 'discrete' ? 1 : 'any');
      if (p.label) r.setAttribute('aria-label', p.label);
      f.seed(p.defaultValue?.length ? p.defaultValue : undefined);
      r.value = [f.get()].flat()[0] ?? min;
      const show = () => { out.textContent = String(+Number(r.value).toFixed(2)); };
      r.addEventListener('input', () => { show(); f.set([Number(r.value)]); });
      show(); row.append(r, out);
      return row;
    },
    // Value: { [item name]: checked }.
    CheckBoxGroup(p, ctx) {
      const items = (p.items || []).filter(isEl).map(i => i.props);
      const f = field(ctx, p, 'CheckBoxGroup', v => items.filter(i => v?.[i.name]).map(i => i.label).join(', '));
      f.seed(items.some(i => i.defaultChecked) ? Object.fromEntries(items.map(i => [i.name, !!i.defaultChecked])) : undefined);
      const el = h('div', 'oui-choices'); el.role = 'group';
      el.append(...items.map(i => {
        const row = h('label', 'oui-choice'), box = h('input', 'oui-checkbox');
        box.type = 'checkbox'; box.checked = !!f.get()?.[i.name];
        box.addEventListener('change', () => { f.set({ ...(f.get() || {}), [i.name]: box.checked }); f.blur(); });
        row.append(box, choiceText(i.label, i.description));
        return row;
      }));
      return el;
    },
    RadioGroup(p, ctx) {
      const items = (p.items || []).filter(isEl).map(i => i.props), group = `oui-r${++uid}`;
      const f = field(ctx, p, 'RadioGroup', v => items.find(i => i.value === v)?.label ?? str(v));
      f.seed(p.defaultValue);
      const el = h('div', 'oui-choices'); el.role = 'radiogroup';
      el.append(...items.map(i => {
        const row = h('label', 'oui-choice'), r = h('input', 'oui-checkbox oui-radio');
        r.type = 'radio'; r.name = group; r.value = str(i.value); r.checked = f.get() === i.value;
        r.addEventListener('change', () => { if (r.checked) { f.set(i.value); f.blur(); } });
        row.append(r, choiceText(i.label, i.description));
        return row;
      }));
      return el;
    },
    // Value: a string (single) or string[] (multiple).
    Chips(p, ctx) {
      const multi = p.type === 'multiple', items = (p.items || []).filter(isEl).map(i => i.props);
      const f = field(ctx, p, 'Chips', v => [v].flat().filter(x => x != null && x !== '').map(x => optLabel(p.items, x)).join(', '));
      f.seed(p.defaultValue);
      const el = h('div', 'oui-chips'); el.role = multi ? 'group' : 'radiogroup';
      const btns = items.map(i => {
        const b = h('button', 'oui-chip', i.label);
        b.type = 'button'; b.role = multi ? 'checkbox' : 'radio';
        b.addEventListener('click', () => {
          const cur = [f.get()].flat().filter(x => x != null && x !== '');
          f.set(multi ? (cur.includes(i.value) ? cur.filter(x => x !== i.value) : [...cur, i.value]) : i.value);
          paint(); f.blur();
        });
        return [b, i.value];
      });
      const paint = () => { const cur = [f.get()].flat(); btns.forEach(([b, v]) => b.setAttribute('aria-checked', String(cur.includes(v)))); };
      paint(); el.append(...btns.map(([b]) => b));
      return el;
    },

    // ── Buttons and lists ──
    Button(p, ctx) {
      const b = h('button', `oui-btn oui-btn-${['primary', 'tertiary'].includes(p.variant) ? p.variant : 'secondary'}${p.type === 'destructive' ? ' oui-btn-danger' : ''}`, p.label);
      b.type = 'button';
      b.addEventListener('click', () => act(ctx, p.label, p.action));
      return b;
    },
    Buttons(p, ctx) { const el = h('div', `oui-buttons${p.direction === 'column' ? ' oui-buttons-column' : ''}`); el.append(...kids(p.buttons, ctx)); return el; },
    ListBlock(p, ctx) {
      const el = h('ol', `oui-list${p.variant === 'image' ? ' oui-list-image' : ''}`);
      el.append(...(p.items || []).filter(isEl).map((n, i) => {
        const x = n.props, li = h('li'), row = h(x.action ? 'button' : 'div', 'oui-list-row'), body = h('div', 'oui-list-body');
        if (x.action) { row.type = 'button'; row.addEventListener('click', () => act(ctx, x.title, x.action)); }
        if (p.variant === 'image' && x.image?.src) { const img = h('img', 'oui-list-img'); img.src = safeUrl(str(x.image.src)); img.alt = str(x.image.alt); img.referrerPolicy = 'no-referrer'; row.append(img); }
        else row.append(h('span', 'oui-list-num', String(i + 1)));
        body.append(h('span', 'oui-list-title', x.title));
        if (x.subtitle) body.append(h('span', 'oui-list-sub', x.subtitle));
        row.append(body);
        if (x.action) row.append(x.actionLabel ? h('span', 'oui-list-action', x.actionLabel) : icon('ph-caret-right'));
        li.append(row);
        return li;
      }));
      return el;
    },
    FollowUpBlock(p, ctx) {
      const el = h('div', 'oui-followups');
      el.append(...(p.items || []).filter(isEl).map(n => {
        const b = h('button', 'oui-followup'); b.type = 'button';
        b.append(icon('ph-arrow-right'), h('span', '', n.props.text));
        b.addEventListener('click', () => act(ctx, n.props.text));
        return b;
      }));
      return el;
    },
    // TerminalVibe extension: recommendation rows (places, products, books…): thumbnail, linked title, description, note.
    RecommendationList(p, ctx) {
      const el = h('div', 'oui-items'), numbered = p.numbered !== false;
      const list = (p.items || []).filter(isEl).map(n => Object.fromEntries(['title', 'url', 'imageQuery', 'description', 'note'].map(k => [k, str(n.props[k])])));
      // Every row gets a thumbnail slot once any row can have a picture, so the text column stays aligned.
      const thumbs = list.some(x => x.imageQuery || safeUrl(x.url));
      const { searchImage, previewImage } = ctx.opts;
      const fromLink = x => safeUrl(x.url) && previewImage ? previewImage(x.url) : null;
      el.append(...list.map((x, i) => {
        const row = h('div', 'oui-item'), body = h('div', 'oui-item-body'), title = h(safeUrl(x.url) ? 'a' : 'div', 'oui-item-title');
        // The picture: the app's image search for imageQuery, else the linked page's preview picture; a shimmer while
        // it loads, a quiet "No preview" tile when nothing is found.
        const src = x.imageQuery && searchImage ? searchImage(x.imageQuery).then(u => u || fromLink(x)) : fromLink(x);
        if (thumbs) {
          const thumb = h('div', 'oui-item-thumb'), img = h('img', 'oui-item-img');
          const empty = () => { img.remove(); thumb.classList.remove('loading'); thumb.classList.add('empty'); thumb.append(icon('ph-image'), h('span', 'oui-item-empty-label', 'No preview')); };
          if (!src) empty();
          else {
            thumb.classList.add('loading');
            img.alt = x.title; img.referrerPolicy = 'no-referrer'; img.decoding = 'async';
            fadeIn(img, () => thumb.classList.remove('loading'));
            img.addEventListener('error', empty);
            img.addEventListener('click', () => openShown(ctx, el, 'img.oui-item-img', img));
            src.then(u => { if (safeUrl(u || '')) img.src = u; else empty(); });
            thumb.append(img);
          }
          row.append(thumb);
        }
        title.textContent = (numbered ? `${i + 1}. ` : '') + x.title;
        if (title.tagName === 'A') { title.href = x.url; title.addEventListener('click', e => { e.preventDefault(); ctx.opts.openUrl?.(x.url); }); }
        body.append(title);
        if (x.description) body.append(md(ctx, 'oui-text oui-item-desc', x.description));
        if (x.note) body.append(md(ctx, 'oui-text oui-item-note', x.note));
        row.append(body);
        return row;
      }));
      return el;
    },

    // ── Layout ──
    Steps(p, ctx) {
      const el = h('ol', 'oui-steps');
      el.append(...(p.items || []).filter(isEl).map((n, i) => {
        const li = h('li'), body = h('div', 'oui-step-body');
        body.append(h('div', 'oui-step-title', n.props.title));
        if (n.props.details) body.append(md(ctx, 'oui-text oui-step-details', n.props.details));
        li.append(h('span', 'oui-step-num', String(i + 1)), body);
        return li;
      }));
      return el;
    },
    Tabs(p, ctx) {
      const el = h('div', 'oui-tabs'), bar = h('div', 'oui-tabbar');
      bar.role = 'tablist';
      const tabs = (p.items || []).filter(isEl).map(n => {
        const b = h('button', 'oui-tab', n.props.trigger), pane = h('div', 'oui-tabpane');
        b.type = 'button'; b.role = 'tab'; pane.role = 'tabpanel';
        pane.append(...kids(n.props.content, ctx));
        return { b, pane };
      });
      const pick = i => tabs.forEach((t, k) => { t.b.setAttribute('aria-selected', String(k === i)); t.b.tabIndex = k === i ? 0 : -1; t.pane.hidden = k !== i; });
      tabs.forEach((t, i) => { t.b.onclick = () => pick(i); });
      bar.append(...tabs.map(t => t.b));
      el.append(bar, ...tabs.map(t => t.pane));
      pick(0);
      return el;
    },
    Accordion(p, ctx) {
      const el = h('div', 'oui-accordion');
      el.append(...(p.items || []).filter(isEl).map((n, i) => {
        const d = h('details', 'oui-acc'), s = h('summary', 'oui-acc-head'), body = h('div', 'oui-acc-body');
        s.append(h('span', '', n.props.trigger), icon('ph-caret-down'));
        body.append(...kids(n.props.content, ctx));
        d.open = i === 0; d.append(s, body);
        return d;
      }));
      return el;
    },
  };
  let uid = 0;
  const choiceText = (label, desc) => {
    const t = h('span', 'oui-choice-text');
    t.append(h('span', 'oui-choice-label', label));
    if (desc) t.append(h('span', 'oui-choice-desc', desc));
    return t;
  };
  const seriesOf = p => (p.series || []).filter(isEl).map(s => ({ name: str(s.props.category), values: s.props.values || [] }));

  // A button: in a form, a step that talks to the agent first validates the form's fields. Then OpenUI's runtime runs
  // the action (@ToAssistant, @OpenUrl, several in order) and calls onAction (below) with each event and the form state.
  function act(ctx, label, action) {
    const b = ctx.block;
    if (b.locked) return;
    const talks = !action || action.steps?.some(s => s.type === 'continue_conversation') || action.type === 'continue_conversation';
    if (talks && ctx.form) {
      const bad = ctx.form.fields.filter(f => !f.check());
      if (bad.length) { b.el.querySelector('.oui-field.invalid :is(input, textarea, select, button)')?.focus(); return; }
    }
    void b.view.triggerAction(str(label), ctx.formName, action);
  }
  function onAction(b, ev) {
    if (ev.type === 'open_url') { if (safeUrl(str(ev.params?.url))) b.opts.openUrl?.(str(ev.params.url)); return; }
    if (ev.type !== 'continue_conversation' || b.locked) return;
    const form = ev.formName ? b.forms.get(ev.formName) : null, raw = ev.formName ? ev.formState?.[ev.formName] || {} : {};
    const values = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v && typeof v === 'object' && 'value' in v ? v.value : v]));
    // The answers people read (label, shown value) ride along: the chat shows them instead of the JSON.
    const answers = form ? form.fields.map(f => [f.label, f.text()]).filter(([, t]) => t) : [];
    b.opts.onAction?.({ message: ev.humanFriendlyMessage, form: ev.formName || null, values, answers, context: ev.params?.context });
    if (b.el.querySelector('input, textarea, select')) lock(b.el); // a submitted form is answered (a row of buttons alone stays usable)
  }

  // A submitted form (or one whose turn has passed): its inputs and buttons stop working, still showing the answers.
  const blocks = new WeakMap();
  function lock(el) {
    const b = blocks.get(el);
    if (!b || b.locked || !el.querySelector('input, textarea, select')) return;
    b.locked = true;
    el.classList.add('oui-locked');
    el.querySelectorAll('input, textarea, select, button:not(.oui-chart-toggle):not(.oui-tab)').forEach(c => {
      c.disabled = true;
      if (c.matches('.oui-btn')) c.title = 'Already submitted';
    });
  }

  // One ```openui block: its own runtime (store, actions) and element.
  function mount(src, opts = {}) {
    const el = h('div', 'oui-block'), b = { el, opts, forms: new Map(), locked: false, view: null };
    blocks.set(el, b);
    const rt = O.createRendererRuntime({ library: O.library, callbacks: () => ({ onAction: ev => onAction(b, ev), onError: () => {} }) });
    rt.mount();
    const { view, tree } = rt.render(String(src), false);
    rt.commit();
    b.view = view;
    if (tree.root) el.append(build(tree.root, { view, opts, block: b, formName: undefined, form: null }));
    return el;
  }

  // A sent ```openui-action block, for people: [label, value] rows (the answers, else the values, else the context).
  function answer(src) {
    let a;
    try { a = JSON.parse(src); } catch { return null; }
    if (!a || typeof a !== 'object') return null;
    const rows = Array.isArray(a.answers) && a.answers.length ? a.answers.filter(Array.isArray).map(([k, v]) => [str(k), str(v)])
      : Object.entries(a.values && typeof a.values === 'object' ? a.values : {}).map(([k, v]) => [k, Array.isArray(v) ? v.map(str).join(', ') : str(v)]);
    if (!rows.length && a.context && typeof a.context === 'object') for (const [k, v] of Object.entries(a.context)) rows.push([k, str(v)]);
    return rows.filter(([, v]) => v);
  }

  // ── Charts (a TerminalVibe drawing of OpenUI's BarChart, LineChart, AreaChart, PieChart) ──
  // Bars and areas grow from zero (grouped, or stacked); a line fits its data; a pie or donut splits one series across
  // the labels (8 slices max, the rest folded into "Other"). Categorical hues in fixed order (validated light/dark sets,
  // 8 max), thin marks, 2px surface gaps, hairline grid, a legend for 2+ series or slices, a hover/focus tooltip and a
  // table view (the light set's contrast relief).
  const HUES = {
    dark: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
    light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
  };
  const NS = 'http://www.w3.org/2000/svg';
  const sv = (tag, attrs = {}, parent) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    parent?.append(el);
    return el;
  };
  function niceScale(lo, hi, n = 4) {
    if (lo === hi) hi = lo + 1;
    const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
    const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, ticks = [];
    for (let t = a; t <= b + step / 2; t += step) ticks.push(+t.toFixed(10));
    return { lo: a, hi: b, ticks };
  }
  // A line's points as a path, breaking the line where a value is missing.
  const linePath = pts => pts.reduce((d, q, i) => !q ? d : d + `${!pts[i - 1] ? 'M' : 'L'}${q[0].toFixed(1)},${q[1].toFixed(1)}`, '');
  // A column from the baseline (y0) to y: 4px rounded data end (only the outer segment of a stack), square at the baseline.
  function barPath(x, w, y0, y, round = true) {
    const up = y <= y0, r = round ? Math.min(4, w / 2, Math.abs(y0 - y)) : 0, s = up ? 1 : -1;
    return `M${x},${y0}V${y + s * r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + s * r}V${y0}Z`;
  }
  // The band between a top and a base line (arrays of [x, y] or null), one closed shape per unbroken run.
  function areaPath(top, base) {
    let d = '';
    for (let i = 0; i < top.length;) {
      if (!top[i]) { i++; continue; }
      let j = i;
      while (j + 1 < top.length && top[j + 1]) j++;
      const run = top.slice(i, j + 1), under = base.slice(i, j + 1).reverse();
      d += linePath(run) + under.map(q => `L${q[0].toFixed(1)},${q[1].toFixed(1)}`).join('') + 'Z';
      i = j + 1;
    }
    return d;
  }
  // A pie/donut slice from angle a0 to a1 (radians, clockwise from 12 o'clock).
  function slicePath(cx, cy, r, ri, a0, a1) {
    const pt = (rad, a) => `${(cx + rad * Math.sin(a)).toFixed(2)},${(cy - rad * Math.cos(a)).toFixed(2)}`, large = a1 - a0 > Math.PI ? 1 : 0;
    return `M${pt(r, a0)}A${r},${r} 0 ${large} 1 ${pt(r, a1)}` + (ri ? `L${pt(ri, a1)}A${ri},${ri} 0 ${large} 0 ${pt(ri, a0)}Z` : `L${cx},${cy}Z`);
  }
  function chart(p) {
    const el = h('div', 'oui-chart'), legend = h('div', 'oui-chart-legend');
    const toggle = h('button', 'oui-chart-toggle'), plot = h('div', 'oui-chart-plot'), table = h('div', 'thr-table-wrap oui-chart-table'), tip = h('div', 'oui-chart-tip');
    toggle.type = 'button'; toggle.title = 'Show table'; toggle.setAttribute('aria-label', 'Show table'); toggle.setAttribute('aria-pressed', 'false');
    toggle.append(icon('ph-rows'));
    toggle.onclick = () => {
      const on = table.hidden;
      table.hidden = !on; toggle.setAttribute('aria-pressed', String(on));
      toggle.title = on ? 'Hide table' : 'Show table'; toggle.setAttribute('aria-label', toggle.title);
    };
    table.hidden = true; tip.hidden = true;
    plot.append(tip);
    el.append(toggle, legend, plot, table);
    const type = p.type, isPie = type === 'pie' || type === 'donut';
    const stacked = !!p.stacked && (type === 'bar' || type === 'area'), height = Math.max(120, Math.min(480, Number(p.height) || 220));
    const NAMES = { bar: 'Bar', line: 'Line', area: 'Area', pie: 'Pie', donut: 'Donut' };
    const data = {
      labels: (Array.isArray(p.labels) ? p.labels : []).map(str),
      series: (p.series || []).slice(0, 8).map(s => ({ name: str(s.name), values: (Array.isArray(s.values) ? s.values : []).map(v => v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v)) })),
    };
    let width = 0;
    const fmt = (v, compact) => v == null ? '–' : new Intl.NumberFormat(undefined, compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 2 }).format(v);
    function drawTable() {
      const t = h('table', 'thr-table'), head = h('tr');
      const cell = (tag, text, num) => { const td = h(tag, '', text); if (num) td.style.textAlign = 'right'; return td; };
      head.append(cell('th', ''), ...data.series.map(s => cell('th', s.name || 'Value', true)));
      const thead = h('thead'), tbody = h('tbody');
      thead.append(head);
      data.labels.forEach((l, i) => { const tr = h('tr'); tr.append(cell('td', l), ...data.series.map(s => cell('td', fmt(s.values[i]), true))); tbody.append(tr); });
      t.append(thead, tbody);
      const scroll = h('div', 'thr-table-scroll');
      scroll.append(t);
      table.replaceChildren(scroll);
    }
    // keys: [{ name, color, note }] (series, or a pie's slices with their share); one key needs no legend.
    function drawLegend(keys) {
      legend.replaceChildren();
      legend.hidden = keys.length < 2;
      if (legend.hidden) return;
      for (const k of keys) {
        const item = h('span', 'oui-chart-key'), mark = h('span', `oui-chart-swatch oui-chart-swatch-${type === 'line' ? 'line' : 'bar'}`);
        mark.style.background = k.color;
        item.append(mark, h('span', '', k.name));
        if (k.note) item.append(h('span', 'oui-chart-key-note', k.note));
        legend.append(item);
      }
    }
    // The readout: a title, then rows of [color, value, name] (values lead, names follow), placed beside x.
    function showTip(title, rows, x, W) {
      tip.replaceChildren(h('div', 'oui-chart-tip-title', title), ...rows.map(([color, value, name]) => {
        const row = h('div', 'oui-chart-tip-row'), key = h('span', 'oui-chart-tip-key');
        key.style.background = color;
        row.append(key, h('strong', '', value), h('span', '', name)); return row;
      }));
      tip.hidden = false;
      placeTip(x, W);
    }
    // Beside the pointer while hovering (so it stays in view when the chart's top is scrolled away); keyboard: top, beside x.
    let ptr = null;
    function placeTip(x, W = plot.clientWidth) {
      const [px, py] = ptr || [x, null], tw = tip.offsetWidth, th = tip.offsetHeight;
      tip.style.left = `${px + 12 + tw > W ? Math.max(0, px - 12 - tw) : Math.max(0, px + 12)}px`;
      tip.style.top = py == null ? '' : `${Math.max(0, Math.min(plot.clientHeight - th, py - th - 12 < 0 ? py + 12 : py - th - 12))}px`;
    }
    // Keyboard: Tab focuses the chart, arrows step through x positions or slices; a click never focuses it (no ring).
    function bindHover(svg, count, show, hide) {
      let at = -1;
      const go = i => { at = i; show(i); };
      svg.addEventListener('pointermove', e => {
        const r = plot.getBoundingClientRect();
        ptr = [e.clientX - r.left, e.clientY - r.top];
        if (!tip.hidden) placeTip();
      });
      svg.addEventListener('pointerleave', () => { at = -1; ptr = null; hide(); });
      svg.addEventListener('mousedown', e => e.preventDefault());
      svg.addEventListener('focus', () => go(Math.max(0, at)));
      svg.addEventListener('blur', () => { at = -1; hide(); });
      svg.addEventListener('keydown', e => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        go(Math.min(count - 1, Math.max(0, at + (e.key === 'ArrowRight' ? 1 : -1))));
      });
      return go;
    }
    function drawPie(W, H, colors) {
      const values = data.series[0]?.values || [];
      let items = data.labels.map((label, i) => ({ label, v: values[i] })).filter(x => x.v > 0);
      if (items.length > 8) items = [...items.slice(0, 7), { label: 'Other', v: items.slice(7).reduce((a, x) => a + x.v, 0) }];
      const total = items.reduce((a, x) => a + x.v, 0);
      if (!total) return;
      const pct = v => `${+(v / total * 100).toFixed(1)}%`;
      drawLegend(items.map((x, i) => ({ name: x.label, color: colors[i], note: pct(x.v) })));
      const r = Math.min(H, W) / 2 - 8, ri = type === 'donut' ? r * 0.6 : 0, cx = W / 2, cy = H / 2;
      const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'oui-chart-svg', role: 'img', tabindex: '0',
        'aria-label': `${NAMES[type]} chart across ${items.length} ${items.length === 1 ? 'part' : 'parts'}. Use the arrow keys or the table for values.` });
      let a = 0;
      const slices = items.map((x, i) => {
        const a0 = a, a1 = (a += x.v / total * Math.PI * 2), mid = (a0 + a1) / 2, rm = (r + ri) / 2 || r / 2;
        const d = items.length === 1 ? `M${cx},${cy - r}A${r},${r} 0 1 1 ${cx - 0.01},${cy - r}Z` + (ri ? `M${cx},${cy - ri}A${ri},${ri} 0 1 0 ${cx - 0.01},${cy - ri}Z` : '') : slicePath(cx, cy, r, ri, a0, a1);
        const path = sv('path', { d, fill: colors[i], 'fill-rule': 'evenodd', class: 'oui-chart-slice' }, svg);
        path.addEventListener('pointerenter', () => go(i));
        return { path, x: cx + rm * Math.sin(mid) };
      });
      const show = i => {
        slices.forEach((s, k) => s.path.classList.toggle('hover', k === i));
        showTip(items[i].label, [[colors[i], fmt(items[i].v), pct(items[i].v)]], slices[i].x, W);
      };
      const go = bindHover(svg, items.length, show, () => { tip.hidden = true; slices.forEach(s => s.path.classList.remove('hover')); });
      plot.prepend(svg);
    }
    function draw() {
      width = plot.clientWidth;
      if (!width) return;
      plot.querySelector('svg')?.remove();
      tip.hidden = true;
      const dark = (getComputedStyle(el).color.match(/\d+/g) || [255, 255, 255]).slice(0, 3).reduce((a, n) => a + Number(n), 0) > 382; // light text = dark theme
      const colors = HUES[dark ? 'dark' : 'light'];
      drawTable();
      if (isPie) return drawPie(width, height, colors);
      drawLegend(data.series.map((s, i) => ({ name: s.name, color: colors[i] })));
      const { labels, series } = data, n = labels.length;
      // Stacks: each series' running total above (or below) the ones before it, positives and negatives apart.
      const stack = stacked && (() => {
        const up = Array(n).fill(0), down = Array(n).fill(0);
        return series.map(s => labels.map((_, i) => {
          const v = s.values[i] || 0, base = v < 0 ? down[i] : up[i];
          if (v < 0) down[i] += v; else up[i] += v;
          return [base, base + v];
        }));
      })();
      const all = stack ? stack.flat(2) : series.flatMap(s => s.values.slice(0, n)).filter(v => v != null);
      if (!n || !all.length) return;
      // Bars and areas grow from zero; a line fits its data (a stock at 250–400 shouldn't flatten against a 0 baseline).
      const zero = type === 'line' ? [] : [0];
      const sc = niceScale(Math.min(...zero, ...all), Math.max(...zero, ...all)), compact = Math.max(Math.abs(sc.lo), Math.abs(sc.hi)) >= 10000;
      const tickText = sc.ticks.map(t => fmt(t, compact));
      const left = Math.max(...tickText.map(t => t.length)) * 6.5 + 12, top = 8, right = 8, bottom = 24;
      const W = width, H = height, pw = Math.max(10, W - left - right), ph = H - top - bottom;
      const y = v => top + ph - ((v - sc.lo) / (sc.hi - sc.lo)) * ph, band = pw / n;
      const cx = i => left + band * i + band / 2;
      const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'oui-chart-svg', role: 'img', tabindex: '0',
        'aria-label': `${stacked ? 'Stacked ' + NAMES[type].toLowerCase() : NAMES[type]} chart of ${series.map(s => s.name).filter(Boolean).join(', ') || 'values'} over ${n} ${n === 1 ? 'category' : 'categories'}. Use the arrow keys or the table for values.` });
      sc.ticks.forEach((t, k) => {
        sv('line', { x1: left, x2: W - right, y1: y(t), y2: y(t), class: t === 0 ? 'oui-chart-base' : 'oui-chart-grid' }, svg);
        sv('text', { x: left - 8, y: y(t) + 4, class: 'oui-chart-tick', 'text-anchor': 'end' }, svg).textContent = tickText[k];
      });
      // X labels that would collide: a few categories each keep theirs, shortened with "…" (the tooltip has the full
      // name); a long run (dates) shows every k-th.
      const fits = Math.max(1, Math.floor((band - 8) / 6.5)), every = n > 12 ? Math.max(1, Math.ceil((Math.max(...labels.map(l => l.length)) * 6.5 + 8) / band)) : 1;
      labels.forEach((l, i) => {
        if (i % every) return;
        sv('text', { x: cx(i), y: H - 6, class: 'oui-chart-tick', 'text-anchor': 'middle' }, svg).textContent = every > 1 || l.length <= fits ? l : l.slice(0, Math.max(1, fits - 1)) + '…';
      });
      const marks = sv('g', {}, svg), groups = [];
      const y0 = y(Math.max(sc.lo, Math.min(0, sc.hi)));
      if (type === 'bar' && stack) {
        // One column per x; segments 2px apart (surface gap), only each direction's outer segment rounded.
        const bw = Math.max(2, Math.min(24, band * 0.6));
        for (let i = 0; i < n; i++) {
          const g = sv('g', { class: 'oui-chart-group' }, marks);
          const outer = sign => stack.findLastIndex(s => Math.sign(s[i][1] - s[i][0]) === sign);
          const topUp = outer(1), topDown = outer(-1);
          stack.forEach((s, k) => {
            const [b, t] = s[i];
            if (b === t) return;
            const dir = t > b ? 1 : -1, isOuter = k === (dir > 0 ? topUp : topDown);
            const yb = y(b) - (b ? dir : 0), yt = y(t) + (isOuter ? 0 : dir);
            if (Math.abs(yb - yt) >= 0.5) sv('path', { d: barPath(cx(i) - bw / 2, bw, yb, yt, isOuter), fill: colors[k] }, g);
          });
          groups.push(g);
        }
      } else if (type === 'bar') {
        const m = series.length, bw = Math.max(2, Math.min(24, (band * 0.72 - (m - 1) * 2) / m)), gw = m * bw + (m - 1) * 2;
        for (let i = 0; i < n; i++) {
          const g = sv('g', { class: 'oui-chart-group' }, marks);
          series.forEach((s, k) => { const v = s.values[i]; if (v != null) sv('path', { d: barPath(cx(i) - gw / 2 + k * (bw + 2), bw, y0, y(v)), fill: colors[k] }, g); });
          groups.push(g);
        }
      } else {
        // Lines (2px, end dot with a surface ring); an area adds a ~10% wash down to zero, or to the layer below it.
        series.forEach((s, k) => {
          const pts = labels.map((_, i) => stack ? [cx(i), y(stack[k][i][1])] : s.values[i] == null ? null : [cx(i), y(s.values[i])]);
          if (type === 'area') {
            const base = labels.map((_, i) => [cx(i), stack ? y(stack[k][i][0]) : y0]);
            sv('path', { d: areaPath(pts, base), fill: colors[k], 'fill-opacity': stack ? 0.2 : 0.1, stroke: 'none' }, marks);
          }
          sv('path', { d: linePath(pts), fill: 'none', stroke: colors[k], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, marks);
          const last = pts.findLast(Boolean);
          if (last) sv('circle', { cx: last[0], cy: last[1], r: 4, fill: colors[k], class: 'oui-chart-dot' }, marks);
        });
      }
      const cross = sv('line', { y1: top, y2: top + ph, class: 'oui-chart-cross', visibility: 'hidden' }, svg);
      // Hover / focus: one readout per x, listing every series (a stack adds its total).
      const show = i => {
        groups.forEach((g, k) => g.classList.toggle('hover', k === i));
        if (type !== 'bar') { cross.setAttribute('x1', cx(i)); cross.setAttribute('x2', cx(i)); cross.setAttribute('visibility', 'visible'); }
        const rows = series.map((s, k) => [colors[k], fmt(s.values[i]), s.name]);
        if (stack && series.length > 1) rows.push(['transparent', fmt(series.reduce((a, s) => a + (s.values[i] || 0), 0)), 'Total']);
        showTip(labels[i], rows, cx(i), W);
      };
      const go = bindHover(svg, n, show, () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); groups.forEach(g => g.classList.remove('hover')); });
      for (let i = 0; i < n; i++) {
        const hit = sv('rect', { x: left + band * i, y: top, width: band, height: ph + bottom, class: 'oui-chart-hit' }, svg);
        hit.addEventListener('pointerenter', () => go(i));
      }
      plot.prepend(svg);
    }
    plot.style.height = `${height}px`;
    new ResizeObserver(() => { if (plot.clientWidth !== width) draw(); }).observe(plot);
    return el;
  }

  window.OpenUIView = { isProgram, mount, lock, answer };
})();
