// OpenUI renderer for chat replies (https://github.com/thesysdev/openui). An agent answers with an ```openui fence
// holding an OpenUI Lang program; OpenUIView.mount runs it through OpenUI's own runtime (vendor/openui.min.js: lang-core
// parser, evaluator, form store and actions) with our component library (openui-lib.mjs) and draws the tree as DOM.
// Buttons hand @ToAssistant / @OpenUrl to opts.onAction / opts.openUrl.
(() => {
  const O = window.OpenUI;
  let parser;
  const parse = src => { try { return (parser ||= O.createParser(O.library.toJSONSchema(), O.library.root)).parse(String(src)); } catch { return null; } };
  // A fence holds UI when it parses to a root component. Memoized: the chat
  // re-checks every closed fence on each transcript rebuild (streaming polls,
  // chat switches), and parsing the same source again is pure cost.
  const _progCache = new Map();
  const isProgram = src => {
    const key = String(src);
    let hit = _progCache.get(key);
    if (hit === undefined) {
      hit = !!parse(key)?.root;
      if (_progCache.size >= 50) _progCache.clear();
      _progCache.set(key, hit);
    }
    return hit;
  };

  const h = (tag, cls, text) => { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; };
  const icon = name => { const i = h('i', `ph ${name}`); i.setAttribute('aria-hidden', 'true'); return i; };
  const isEl = v => v && typeof v === 'object' && v.type === 'element';
  const str = v => v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  const md = (ctx, cls, text) => { const d = h('div', cls); if (ctx.opts.markdown) d.innerHTML = ctx.opts.markdown(str(text)); else d.textContent = str(text); return d; };
  const kids = (list, ctx) => (Array.isArray(list) ? list : [list]).filter(isEl).map(n => build(n, ctx));
  // A failed component/block is shown, not blank: a short message plus the raw source, collapsed.
  const shortErr = e => { const m = (e && e.message) || String(e || ''); return m.length > 200 ? `${m.slice(0, 197)}…` : m; };
  function errorBox(detail, raw) {
    const el = h('div', 'openui-error');
    el.setAttribute('role', 'alert');
    const msg = detail ? shortErr(detail) : '';
    const head = h('div', 'openui-error-head');
    head.append(icon('ph-warning-circle'), h('span', 'openui-error-title', 'Component failed to render'));
    el.append(head);
    if (msg) el.append(h('div', 'openui-error-msg', msg));
    const src = raw == null ? '' : String(raw);
    if (src) {
      const det = h('details', 'openui-error-source');
      det.append(h('summary', '', 'Show source'), h('pre', 'openui-error-pre', src));
      el.append(det);
    }
    return el;
  }
  function build(node, ctx) {
    const make = C[node.typeName];
    try { return make ? make(node.props || {}, ctx) : document.createTextNode(''); }
    catch (e) {
      console.warn('[openui]', node.typeName, e);
      let snippet = '';
      try { snippet = `${node.typeName} ${JSON.stringify(node.props || {}).slice(0, 300)}`; } catch { snippet = String(node.typeName); }
      return errorBox(e, snippet); // one bad component, not a blank block
    }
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
  // The image viewer on one picture, with the block's other loaded pictures a step away.
  const viewImage = (ctx, img) => openShown(ctx, img.closest('.oui-block') || img.parentElement, 'img.oui-viewable', img);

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
          a.href = s.url; a.draggable = true; a.addEventListener('click', e => { e.preventDefault(); ctx.opts.openUrl?.(s.url); });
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
      else if (u && isLocal(u)) Promise.resolve(ctx.opts.loadImage?.(u.replace(/^file:\/\//i, ''))).then(s => { if (s) img.src = s; else img.replaceWith(brokenImage(img.alt)); }).catch(() => img.replaceWith(brokenImage(img.alt)));
      else if (!u && p.alt) Promise.resolve(ctx.opts.searchImage?.(str(p.alt))).then(s => { if (safeUrl(s || '')) img.src = s; else img.replaceWith(brokenImage(img.alt)); }).catch(() => img.replaceWith(brokenImage(img.alt)));
      // Click to open it full screen (with every picture of the block); inside a clickable card or option the click is
      // the card's, so there it only joins the viewer's set.
      img.classList.add('oui-viewable');
      if (ctx.inAction) img.classList.remove('oui-zoomable');
      else img.addEventListener('click', e => { if (img.naturalWidth) { e.stopPropagation(); viewImage(ctx, img); } });
      img.addEventListener('error', () => { if (img.getAttribute('src')) img.replaceWith(brokenImage(img.alt)); }); // a dead URL: a quiet placeholder
      return img;
    },
    // A mosaic of up to 5 tiles (one large, the rest small, "+N" on the last); a click opens them all in the viewer.
    ImageGallery(p, ctx) {
      const el = h('div', 'oui-gallery'), failed = new Set();
      // Local files too (like Image): read through opts.loadImage; the viewer gets the loaded data: src.
      const list = (p.images || []).map(x => ({ src: str(x?.src), label: str(x?.alt || x?.details) })).filter(x => safeUrl(x.src) || isLocal(x.src));
      const count = () => { el.dataset.count = String(Math.min(5, list.length - failed.size)); };
      el.append(...list.slice(0, 5).map((x, i) => {
        const tile = h('button', 'oui-gallery-tile'), img = fadeIn(h('img'));
        tile.type = 'button'; tile.title = x.label; tile.setAttribute('aria-label', x.label || `Image ${i + 1}`);
        if (safeUrl(x.src)) img.src = x.src;
        else ctx.opts.loadImage?.(x.src.replace(/^file:\/\//i, '')).then(s => { if (s) img.src = x.src = s; else img.dispatchEvent(new Event('error')); }).catch(() => img.dispatchEvent(new Event('error')));
        img.alt = x.label; img.referrerPolicy = 'no-referrer'; img.loading = 'lazy'; img.decoding = 'async';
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
      // The chat's own code block (label, Copy, Run); the phone has no such buttons, only colors.
      const el = h('div'), text = str(p.codeString), lang = str(p.language);
      if (ctx.opts.codeBlock) { el.innerHTML = ctx.opts.codeBlock(text, lang); return el.firstChild; }
      const pre = h('pre', 'thr-code'), code = h('code', 'hljs', text);
      if (ctx.opts.highlight) code.innerHTML = ctx.opts.highlight(text, lang);
      pre.append(code);
      return pre;
    },
    Separator() { const el = h('div', 'oui-divider'); el.role = 'separator'; return el; },
    TagBlock(p) { const el = h('div', `oui-tags oui-tags-${p.size || 'sm'}`); el.append(...(p.tags || []).map(t => h('span', 'oui-tag', str(t)))); return el; },
    Tag(p, ctx) {
      const el = h('span', `oui-tag oui-tag-${p.size || 'sm'} oui-tone-${tone(p.variant)}`);
      if (isEl(p.icon)) el.append(build(p.icon, ctx));
      el.append(h('span', '', str(p.text)));
      return el;
    },
    // A Lucide glyph by name (the app's vendored icon font); an unknown name falls back to its category's icon, then a circle.
    Icon(p, ctx) {
      const i = h('i', 'ph oui-icon');
      i.setAttribute('aria-hidden', 'true');
      ctx.opts.icons?.().then(map => { const cp = map[str(p.name)] ?? map[ICON_FALLBACKS[str(p.category)]] ?? map.circle; if (cp) i.textContent = String.fromCodePoint(cp); }).catch(() => {});
      return i;
    },
    MarkDownRenderer: (p, ctx) => md(ctx, `oui-text oui-md${p.variant === 'card' || p.variant === 'sunk' ? ` oui-md-${p.variant}` : ''}`, p.textMarkdown),
    // A lighter Callout: a light wash of its tone and a toned title, no icon and no edge.
    TextCallout(p, ctx) {
      const t = tone(p.variant), el = h('div', `oui-textcallout oui-tone-${t}`);
      el.role = t === 'danger' || t === 'warning' ? 'alert' : 'status';
      if (p.title) el.append(h('div', 'oui-callout-title', p.title));
      if (p.description) el.append(md(ctx, 'oui-text oui-callout-desc', p.description));
      return el;
    },
    ImageBlock: (p, ctx) => { const img = C.Image(p, ctx); img.classList?.add('oui-image-block'); return img; },
    InlineHeader(p) {
      const el = h('div', 'oui-inline-header');
      el.append(h('div', 'oui-inline-heading', p.heading));
      if (p.description) el.append(h('div', 'oui-subtitle', p.description));
      return el;
    },
    Label: p => h('div', 'oui-label', p.text),
    // Name / value rows; a header row (quiet) and a footer row (a total) when size is default.
    EntityList(p) {
      const el = h('div', `oui-entities oui-entities-${p.size === 'small' ? 'small' : 'default'}`);
      const row = (r, cls) => {
        const left = h('span', 'oui-entity-left', str(r?.left)), right = h('span', `oui-entity-right${r?.rightVariant === 'number' ? ' oui-num' : ''}`, str(r?.right));
        const d = h('div', `oui-entity${cls ? ' ' + cls : ''}`); d.append(left, right); return d;
      };
      if (p.size !== 'small' && p.header) el.append(row(p.header, 'oui-entity-head'));
      el.append(...(p.rows || []).map(r => row(r)));
      if (p.size !== 'small' && p.footer) el.append(row(p.footer, 'oui-entity-foot'));
      return el;
    },
    // Cells edit in place; Save changes sends the edited rows (OpenUI's "Save Changes" action with the table as its form).
    EditableTable(p, ctx) {
      const name = str(p.name) || 'table', cols = (p.columns || []).filter(c => c && typeof c === 'object');
      const base = (p.data || []).filter(r => r && typeof r === 'object').map(r => ({ id: str(r.id), values: cols.map((_, i) => r.values?.[i] ?? '') }));
      const rows = base.map(r => ({ id: r.id, values: [...r.values] }));
      const el = h('div', 'oui-etable'), wrap = h('div', 'thr-table-wrap oui-table'), scroll = h('div', 'thr-table-scroll'), t = h('table', 'thr-table');
      const head = h('tr'), tbody = h('tbody'), thead = h('thead');
      head.append(...cols.map(c => { const th = h('th', '', str(c.header || c.key)); if (c.type === 'number') th.style.textAlign = 'right'; if (c.width) th.style.width = `${Number(c.width)}px`; return th; }));
      thead.append(head);
      const changed = () => rows.flatMap((r, i) => r.values.map((v, k) => str(v) !== str(base[i].values[k]) ? [i, k] : null)).filter(Boolean);
      const count = h('span', 'oui-etable-count'), reset = plainBtn('Reset', 'tertiary'), save = plainBtn('Save changes', 'primary');
      const cells = [];
      const paint = () => {
        const n = changed().length;
        count.textContent = n ? `${n} ${n === 1 ? 'change' : 'changes'}` : '';
        if (!ctx.block.locked) { save.disabled = !n; reset.disabled = !n; }
        cells.forEach(({ ctl, i, k }) => ctl.closest('td').classList.toggle('oui-cell-changed', str(rows[i].values[k]) !== str(base[i].values[k])));
      };
      rows.forEach((r, i) => {
        const tr = h('tr');
        tr.append(...cols.map((c, k) => {
          const td = h('td', 'oui-cell'); let ctl;
          if (c.type === 'select') {
            ctl = h('select', 'oui-cell-input');
            ctl.append(...(c.options || []).map(o => { const op = h('option', '', str(o.label)); op.value = str(o.value); return op; }));
          } else {
            ctl = h('input', 'oui-cell-input');
            ctl.type = c.type === 'number' ? 'number' : c.type === 'date-single' ? 'date' : c.type === 'url' ? 'url' : 'text';
          }
          ctl.value = str(r.values[k]); ctl.setAttribute('aria-label', `${str(c.header || c.key)}, row ${i + 1}`);
          if (c.type === 'number') ctl.style.textAlign = 'right';
          ctl.addEventListener(c.type === 'select' ? 'change' : 'input', () => { r.values[k] = c.type === 'number' && ctl.value !== '' ? Number(ctl.value) : ctl.value; paint(); });
          cells.push({ ctl, i, k });
          td.append(ctl);
          return td;
        }));
        tbody.append(tr);
      });
      t.append(thead, tbody); scroll.append(t); wrap.append(scroll);
      // What people read in the sent message: each changed cell as "row · column" → new value.
      const rowName = i => str(rows[i].values[0]) || rows[i].id;
      ctx.block.forms.set(name, { fields: [], answers: () => changed().map(([i, k]) => [`${rowName(i)} · ${str(cols[k].header || cols[k].key)}`, str(rows[i].values[k])]) });
      reset.onclick = () => { rows.forEach((r, i) => { r.values = [...base[i].values]; }); cells.forEach(({ ctl, i, k }) => { ctl.value = str(rows[i].values[k]); }); paint(); };
      save.onclick = () => {
        if (ctx.block.locked || !changed().length) return;
        ctx.view.setFieldValue(name, 'EditableTable', name, rows.map(r => ({ id: r.id, ...Object.fromEntries(cols.map((c, k) => [str(c.key || k), r.values[k]])) })), false);
        try { ctx.view.triggerAction('Save changes', name)?.catch?.(() => {}); } catch { }
      };
      const bar = h('div', 'oui-etable-bar');
      bar.append(count, reset, save);
      el.append(wrap, bar);
      paint();
      return el;
    },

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
    BarChart: p => chart({ ...axes(p), type: 'bar', stacked: p.variant === 'stacked', labels: p.labels, series: seriesOf(p), height: p.height }),
    LineChart: p => chart({ ...axes(p), type: 'line', labels: p.labels, series: seriesOf(p), height: p.height }),
    AreaChart: p => chart({ ...axes(p), type: 'area', stacked: p.variant === 'stacked', labels: p.labels, series: seriesOf(p), height: p.height }),
    HorizontalBarChart: p => chart({ ...axes(p), type: 'hbar', stacked: p.variant === 'stacked', labels: p.labels, series: seriesOf(p) }),
    RadarChart: p => chart({ type: 'radar', labels: p.labels, series: seriesOf(p) }),
    PieChart: p => chart({ type: p.variant === 'donut' ? 'donut' : 'pie', semi: p.appearance === 'semiCircular', labels: p.labels, series: [{ name: '', values: p.values || [] }] }),
    RadialChart: p => chart({ type: 'radial', labels: p.labels, series: [{ name: '', values: p.values || [] }] }),
    SingleStackedBarChart: p => chart({ type: 'stackbar', labels: p.labels, series: [{ name: '', values: p.values || [] }] }),
    ScatterChart: p => chart({ ...axes(p), type: 'scatter', datasets: (p.datasets || []).filter(isEl).map(d => ({ name: str(d.props.name),
      points: (d.props.points || []).map(q => isEl(q) ? q.props : q).filter(q => q && Number.isFinite(Number(q.x)) && Number.isFinite(Number(q.y)))
        .map(q => ({ x: Number(q.x), y: Number(q.y), z: q.z == null ? null : Number(q.z) })) })) }),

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
      const errId = `oui-error-${++uid}`, hintId = `oui-hint-${++uid}`;
      err.id = errId; err.setAttribute('role', 'alert'); err.hidden = true;
      const slot = { label: str(p.label), error: e => {
        err.textContent = e || ''; err.hidden = !e; el.classList.toggle('invalid', !!e);
        el.querySelectorAll('input, textarea, select').forEach(c => c.setAttribute('aria-invalid', String(!!e))); // red edge: the shared input rule
      } };
      const control = isEl(p.input) ? build(p.input, { ...ctx, slot }) : '';
      // A single text control gets the label's click; groups label themselves.
      if (control.matches?.('input, textarea, select')) { control.id = `oui-${++uid}`; lab.htmlFor = control.id; }
      el.append(lab, control);
      let hint = null;
      if (p.hint) { hint = h('span', 'oui-hint', p.hint); hint.id = hintId; el.append(hint); }
      if (control && typeof control === 'object' && control.setAttribute)
        control.setAttribute('aria-describedby', hint ? `${hintId} ${errId}` : errId);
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
    // Value: { [item name]: on }. Settings-style rows: label and description, the switch at the right.
    SwitchGroup(p, ctx) {
      const items = (p.items || []).filter(isEl).map(i => i.props);
      const f = field(ctx, p, 'SwitchGroup', v => items.filter(i => v?.[i.name]).map(i => i.label || i.name).join(', '));
      f.seed(Object.fromEntries(items.map(i => [i.name, !!i.defaultChecked])));
      const el = h('div', `oui-switches${p.variant === 'card' || p.variant === 'sunk' ? ` oui-switches-${p.variant}` : ''}`); el.role = 'group';
      el.append(...items.map(i => {
        const row = h('label', 'oui-switch-row'), sw = h('input', 'oui-switch');
        sw.type = 'checkbox'; sw.role = 'switch'; sw.checked = !!f.get()?.[i.name];
        sw.addEventListener('change', () => { f.set({ ...(f.get() || {}), [i.name]: sw.checked }); f.blur(); });
        row.append(choiceText(i.label || i.name, i.description), sw);
        return row;
      }));
      return el;
    },
    // Value like Chips. Cards: an optional icon or picture on top, title, subtitle; the picked ones take the accent edge.
    OptionCards(p, ctx) {
      const multi = p.type === 'multiple', items = (p.items || []).filter(isEl).map(i => i.props);
      const f = field(ctx, p, 'OptionCards', v => [v].flat().filter(x => x != null && x !== '').map(x => items.find(i => i.value === x)?.title ?? str(x)).join(', '));
      f.seed(p.defaultValue);
      const el = h('div', 'oui-options'); el.role = multi ? 'group' : 'radiogroup';
      const btns = items.map(i => {
        const b = h('button', 'oui-option');
        b.type = 'button'; b.role = multi ? 'checkbox' : 'radio'; b.disabled = !!i.disabled;
        if (isEl(i.topContent)) { const top = h('span', 'oui-option-top'); top.append(build(i.topContent, { ...ctx, inAction: true })); b.append(top); }
        b.append(h('span', 'oui-option-title', i.title));
        if (i.subtitle) b.append(h('span', 'oui-option-sub', i.subtitle));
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
    IconButton(p, ctx) {
      const size = { 'extra-small': 'xs', small: 'sm', large: 'lg' }[p.size] || 'md';
      const b = h('button', `oui-btn oui-btn-${['primary', 'tertiary'].includes(p.variant) ? p.variant : 'secondary'} oui-icon-btn oui-icon-btn-${size}${p.shape === 'circle' ? ' oui-icon-btn-circle' : ''}`);
      b.type = 'button'; b.title = str(p.name); b.setAttribute('aria-label', str(p.name));
      if (isEl(p.icon)) b.append(build(p.icon, ctx));
      b.addEventListener('click', () => act(ctx, p.name, p.action));
      return b;
    },
    ListBlock(p, ctx) {
      const el = h('ol', `oui-list${p.variant === 'image' ? ' oui-list-image' : ''}`);
      el.append(...(p.items || []).filter(isEl).map((n, i) => {
        const x = n.props, li = h('li'), row = h(x.action ? 'button' : 'div', 'oui-list-row'), body = h('div', 'oui-list-body');
        if (x.action) { row.type = 'button'; row.addEventListener('click', () => act(ctx, x.title, x.action)); }
        if (p.variant === 'image' && x.image && (x.image.src || x.image.alt)) {
          const img = h('img', 'oui-list-img oui-viewable'), u = str(x.image.src);
          img.alt = str(x.image.alt); img.referrerPolicy = 'no-referrer';
          if (safeUrl(u)) img.src = u;
          else if (u && isLocal(u)) Promise.resolve(ctx.opts.loadImage?.(u.replace(/^file:\/\//i, ''))).then(s => { if (s) img.src = s; else img.replaceWith(brokenImage(img.alt)); }).catch(() => img.replaceWith(brokenImage(img.alt)));
          else if (!u && x.image.alt) Promise.resolve(ctx.opts.searchImage?.(str(x.image.alt))).then(s => { if (safeUrl(s || '')) img.src = s; else img.replaceWith(brokenImage(img.alt)); }).catch(() => img.replaceWith(brokenImage(img.alt)));
          else Promise.resolve().then(() => img.replaceWith(brokenImage(img.alt))).catch(() => {});
          img.addEventListener('error', () => { if (img.getAttribute('src')) img.replaceWith(brokenImage(img.alt)); });
          if (!x.action) { img.classList.add('oui-zoomable'); img.addEventListener('click', () => { if (img.naturalWidth) viewImage(ctx, img); }); }
          row.append(img);
        }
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
            src.then(u => { if (safeUrl(u || '')) img.src = u; else empty(); }).catch(() => empty());
            thumb.append(img);
          }
          row.append(thumb);
        }
        title.textContent = (numbered ? `${i + 1}. ` : '') + x.title;
        if (title.tagName === 'A') { title.href = x.url; title.draggable = true; title.addEventListener('click', e => { e.preventDefault(); ctx.opts.openUrl?.(x.url); }); }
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
        const tabId = `oui-tab-${++uid}`, paneId = `oui-tabpane-${++uid}`;
        b.id = tabId; b.setAttribute('aria-controls', paneId);
        pane.id = paneId; pane.setAttribute('aria-labelledby', tabId);
        b.type = 'button'; b.role = 'tab'; pane.role = 'tabpanel';
        pane.append(...kids(n.props.content, ctx));
        return { b, pane };
      });
      let selected = 0;
      const pick = i => { selected = i; tabs.forEach((t, k) => { t.b.setAttribute('aria-selected', String(k === i)); t.b.tabIndex = k === i ? 0 : -1; t.pane.hidden = k !== i; }); };
      tabs.forEach((t, i) => { t.b.onclick = () => pick(i); });
      bar.addEventListener('keydown', e => {
        if (!tabs.length) return;
        const cur = tabs.findIndex(t => t.b === e.target);
        const from = cur >= 0 ? cur : selected;
        let next;
        if (e.key === 'ArrowRight') next = (from + 1) % tabs.length;
        else if (e.key === 'ArrowLeft') next = (from - 1 + tabs.length) % tabs.length;
        else if (e.key === 'Home') next = 0;
        else if (e.key === 'End') next = tabs.length - 1;
        else return;
        e.preventDefault(); pick(next); tabs[next].b.focus();
      });
      bar.append(...tabs.map(t => t.b));
      el.append(bar, ...tabs.map(t => t.pane));
      pick(0);
      return el;
    },
    Accordion(p, ctx) {
      const el = h('div', 'oui-accordion');
      el.append(...(p.items || []).filter(isEl).map((n, i) => {
        const d = h('details', 'oui-acc'), s = h('summary', 'oui-acc-head'), body = h('div', 'oui-acc-body');
        s.append(icon('ph-caret-right'), h('span', '', n.props.trigger));
        body.append(...kids(n.props.content, ctx));
        d.open = i === 0; d.append(s, body);
        return d;
      }));
      return el;
    },
    // Titled sections: foldable ones open on the first (like Accordion), flat ones are headings over their content.
    SectionBlock(p, ctx) {
      const flat = p.isFoldable === false, el = h('div', `oui-sections${flat ? ' oui-sections-flat' : ''}`);
      el.append(...(p.sections || []).filter(isEl).map((n, i) => {
        const body = h('div', 'oui-acc-body');
        body.append(...kids(n.props.content, ctx));
        if (flat) { const s = h('section', 'oui-section'); s.append(h('div', 'oui-section-title', n.props.trigger), body); return s; }
        const d = h('details', 'oui-acc'), s = h('summary', 'oui-acc-head');
        s.append(icon('ph-caret-right'), h('span', '', n.props.trigger));
        d.open = i === 0; d.append(s, body);
        return d;
      }));
      return el;
    },
    Carousel(p, ctx) {
      const v = p.variant === 'card' || p.variant === 'sunk' ? p.variant : 'clear';
      return carousel((p.children || []).filter(Array.isArray).map(slide => { const s = h('div', `oui-slide oui-slide-${v}`); s.append(...kids(slide, ctx)); return s; }));
    },

    // ── Card building blocks ──
    Text: (p, ctx) => textEl(p, ctx, false),
    BoldText: (p, ctx) => textEl(p, ctx, true),
    IconText(p, ctx) {
      const size = { xs: 'xs', s: 's', sm: 's', l: 'l', lg: 'l', xl: 'xl' }[p.iconSize] || 'm';
      const el = h('div', `oui-icontext${p.layout === 'vertical' ? ' oui-vertical' : ''}`), tile = h('span', `oui-icon-tile oui-icon-tile-${size} oui-icon-${p.iconVariant || 'neutral'}`);
      if (isEl(p.icon)) tile.append(build(p.icon, ctx));
      el.append(tile, titled(p));
      return el;
    },
    ImageText(p, ctx) {
      const el = h('div', `oui-icontext${p.layout === 'vertical' ? ' oui-vertical' : ''}`), img = picture(p, ctx, 'oui-imagetext-img'), n = Math.max(16, Math.min(96, Number(p.imageSize) || 32));
      img.style.width = img.style.height = `${n}px`;
      el.append(img, titled(p));
      return el;
    },
    ImageTextLarge(p, ctx) {
      const el = h('div', 'oui-imagetext-large');
      el.append(picture(p, ctx, 'oui-imagetext-large-img'), titled(p));
      return el;
    },
    MetricIndicatorInline: p => metric(p, false),
    MetricIndicatorWithStrikethrough: p => metric(p, true),

    // ── Card blocks: 2+ cards in a grid, or a carousel; a block action makes each card a button that sends it. ──
    SnippetCardBlock: (p, ctx) => cards(p, ctx, 'snippet', (x, c) => {
      const el = h('div', 'oui-snippet');
      el.append(...kids([x.lhs, x.rhs], c));
      return el;
    }),
    OverviewCardBlock: (p, ctx) => cards(p, ctx, 'overview', (x, c) => {
      const el = h('div', 'oui-overview');
      el.append(...kids([x.top, x.bottom], c));
      return el;
    }),
    ContextCardBlock: (p, ctx) => cards(p, ctx, 'context', (x, c, card) => {
      const el = h('div', 'oui-context');
      if (x.bgColor === 'gray') card.classList.add('oui-cardx-gray');
      if (x.bgImageSrc) cardImage(card, x.bgImageSrc, x.bgImageAlt, c);
      el.append(isEl(x.title) ? build(x.title, c) : h('div', 'oui-cardx-title', str(x.title)));
      if (x.body) el.append(md(c, 'oui-text oui-cardx-body', x.body));
      return el;
    }),
    CompositeCardBlock: (p, ctx) => cards(p, ctx, 'composite', (x, c) => {
      const el = h('div', 'oui-composite');
      if (isEl(x.header)) el.append(build(x.header, c));
      const body = h('div', 'oui-composite-body');
      body.append(...kids(x.body || [], c));
      if (body.childNodes.length) el.append(body);
      const f = x.footer && typeof x.footer === 'object' ? x.footer : null;
      if (f && (isEl(f.price) || isEl(f.button))) { const foot = h('div', 'oui-composite-foot'); foot.append(...kids([f.price, f.button], c)); el.append(foot); }
      return el;
    }),
    VisualCardBlock: (p, ctx) => cards(p, ctx, 'visual', (x, c, card) => {
      const el = h('div', 'oui-visual');
      if (x.bgImageSrc) cardImage(card, x.bgImageSrc, x.bgImageAlt, c);
      if (isEl(x.tag)) { const t = h('div', 'oui-visual-tag'); t.append(build(x.tag, c)); el.append(t); }
      const body = h('div', 'oui-visual-body');
      body.append(...kids([x.body], c));
      el.append(body);
      return el;
    }),
  };
  const plainBtn = (label, variant) => { const b = h('button', `oui-btn oui-btn-${variant}`, label); b.type = 'button'; return b; };
  // Status tones (Tag, TextCallout, IconText): error is OpenUI's "danger".
  const tone = v => ({ info: 'info', success: 'success', warning: 'warning', danger: 'danger', error: 'danger' })[v] || 'neutral';
  const ICON_FALLBACKS = { account: 'user', people: 'users', finance: 'dollar-sign', charts: 'chart-line', time: 'clock', travel: 'plane',
    security: 'shield', development: 'code', communication: 'message-square', files: 'file', navigation: 'map-pin', notifications: 'bell',
    weather: 'cloud', 'food-beverage': 'cooking-pot', home: 'house', mail: 'mail', science: 'microscope', medical: 'heart-pulse',
    devices: 'smartphone', multimedia: 'music', nature: 'tree-pine', buildings: 'building', design: 'palette', math: 'calculator',
    gaming: 'gamepad', photography: 'camera', shopping: 'shopping-cart', education: 'graduation-cap', arrows: 'arrow-right' };
  const axes = p => ({ xLabel: p.xLabel, yLabel: p.yLabel });
  const titled = p => {
    const t = h('span', `oui-titled${p.bold ? ' oui-bold' : ''}`);
    t.append(h('span', 'oui-titled-title', str(p.title)));
    if (p.subtitle) t.append(h('span', 'oui-titled-sub', str(p.subtitle)));
    return t;
  };
  const picture = (p, ctx, cls) => { const img = C.Image({ src: p.src, alt: p.alt }, ctx); img.classList?.remove('oui-image'); img.classList?.add(cls); return img; };
  // A value with its subtext; numbers in tabular figures, a "metric" subtext tinted by its sign (+12% green, -3% red).
  function textEl(p, ctx, bold) {
    const el = h('div', `oui-t oui-t-${['xs', 'md', 'lg'].includes(p.size) ? p.size : 'sm'}${bold ? ' oui-bold' : ''}`);
    el.append(h('span', `oui-t-value${p.variant === 'number' ? ' oui-num' : ''}`, str(p.value)));
    if (p.subtext) {
      const m = p.subtextVariant === 'metric', s = str(p.subtext).trim();
      el.append(h('span', `oui-t-sub${p.subtextVariant === 'number' || m ? ' oui-num' : ''}${m && /^[+↑]/.test(s) ? ' oui-up' : m && /^[-−↓]/.test(s) ? ' oui-down' : ''}`, s));
    }
    return el;
  }
  function metric(p, strike) {
    const el = h('div', 'oui-metric'), row = h('div', 'oui-metric-row');
    row.append(h('span', 'oui-metric-value oui-num', str(p.value)));
    if (strike && p.previousValue) row.append(h('s', 'oui-metric-prev oui-num', str(p.previousValue)));
    const t = p.trend && typeof p.trend === 'object' ? p.trend : null;
    if (t && Number.isFinite(Number(t.value))) {
      const up = t.direction !== 'down', tr = h('span', `oui-trend ${up ? 'oui-up' : 'oui-down'}`);
      tr.append(icon(up ? 'ph-trend-up' : 'ph-trend-down'), h('span', 'oui-num', `${+Math.abs(Number(t.value)).toFixed(2)}%`));
      row.append(tr);
    }
    el.append(row);
    if (p.subtext) el.append(h('span', 'oui-t-sub', str(p.subtext)));
    return el;
  }
  // A card's background picture: fills the card behind its content (a flat scrim keeps the text readable). It opens full
  // screen from a corner button shown on hover (the only way on a card with an action) or, on a card without one, a
  // click anywhere on the card.
  function cardImage(card, src, alt, ctx) {
    const img = C.Image({ src, alt }, { ...ctx, inAction: true });
    if (!img.classList) return;
    img.classList.remove('oui-image'); img.classList.add('oui-cardx-bg');
    card.classList.add('oui-cardx-has-bg');
    const open = () => { if (img.naturalWidth) viewImage(ctx, img); };
    const btn = h('button', 'oui-img-expand');
    btn.type = 'button'; btn.title = 'View image'; btn.setAttribute('aria-label', 'View image');
    btn.append(icon('ph-corners-out'));
    btn.addEventListener('click', e => { e.stopPropagation(); open(); });
    img.addEventListener('error', () => btn.remove());
    if (!card.classList.contains('oui-cardx-action')) {
      card.classList.add('oui-zoomable');
      card.addEventListener('click', e => { if (!e.target.closest('button, a')) open(); });
    }
    card.prepend(img);
    card.append(btn);
  }
  // The grid (or carousel) of a card block. With a block action, a card is a button; its action carries the card's id and
  // title as context (OpenUI's "Selected item: {…}").
  function cards(p, ctx, kind, inner) {
    const items = (p.items || []).filter(isEl).map(n => n.props), list = items.map(x => {
      // A div with the button role, not a <button>: a composite card's footer holds a real Button.
      const clickable = p.action != null, card = h('div', `oui-cardx oui-cardx-${kind}${clickable ? ' oui-cardx-action' : ''}`);
      card.append(inner(x, clickable ? { ...ctx, inAction: true } : ctx, card));
      if (clickable) {
        card.role = 'button'; card.tabIndex = 0;
        const title = card.querySelector('.oui-titled-title, .oui-t-value, .oui-cardx-title, .oui-tag')?.textContent || '';
        const go = () => act(ctx, title, withItem(p.action, { id: x.id, title: title || undefined }));
        card.addEventListener('click', e => { if (!e.target.closest('button, a')) go(); });
        card.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); go(); } });
      }
      return card;
    });
    if (p.layout === 'carousel' && kind !== 'snippet') return carousel(list, kind);
    const grid = h('div', `oui-cards oui-cards-${kind}`);
    const gap = typeof p.gap === 'number' ? `${p.gap}px` : /^\d+(\.\d+)?(px|rem|em)?$/.test(str(p.gap)) ? (/\d$/.test(str(p.gap)) ? `${p.gap}px` : str(p.gap)) : '';
    if (gap) grid.style.gap = gap;
    grid.append(...list);
    return grid;
  }
  function withItem(action, item) {
    const context = Object.fromEntries(Object.entries(item).filter(([, v]) => v !== undefined));
    if (!action || typeof action !== 'object') return { type: 'continue_conversation', context };
    if (!Array.isArray(action.steps) || !Object.keys(context).length) return action;
    const suffix = `Selected item: ${JSON.stringify(context)}`;
    return { ...action, steps: action.steps.map(s => s.type !== 'continue_conversation' ? s
      : { ...s, context: s.context == null ? suffix : `${typeof s.context === 'string' ? s.context : JSON.stringify(s.context)}\n${suffix}` }) };
  }
  // Slides in a horizontal scroller (snap, no scrollbar) with previous / next buttons over its top right.
  function carousel(slides, kind = 'slides') {
    const el = h('div', `oui-carousel oui-carousel-${kind}`), track = h('div', 'oui-carousel-track'), nav = h('div', 'oui-carousel-nav');
    track.append(...slides);
    const btn = (dir, name, label) => {
      const b = h('button', 'oui-carousel-btn'); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.append(icon(name));
      b.onclick = () => track.scrollBy({ left: dir * Math.max(160, track.clientWidth * 0.8), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return b;
    };
    const prev = btn(-1, 'ph-caret-left', 'Previous'), next = btn(1, 'ph-caret-right', 'Next');
    const paint = () => { prev.disabled = track.scrollLeft < 4; next.disabled = track.scrollLeft + track.clientWidth > track.scrollWidth - 4; nav.hidden = track.scrollWidth <= track.clientWidth + 4; };
    track.addEventListener('scroll', paint, { passive: true });
    new ResizeObserver(paint).observe(track);
    nav.append(prev, next);
    el.append(nav, track);
    return el;
  }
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
    try { b.view.triggerAction(str(label), ctx.formName, action)?.catch?.(() => {}); } catch { }
  }
  function onAction(b, ev) {
    if (ev.type === 'open_url') { if (safeUrl(str(ev.params?.url))) b.opts.openUrl?.(str(ev.params.url)); return; }
    if (ev.type !== 'continue_conversation' || b.locked) return;
    const form = ev.formName ? b.forms.get(ev.formName) : null, raw = ev.formName ? ev.formState?.[ev.formName] || {} : {};
    const values = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v && typeof v === 'object' && 'value' in v ? v.value : v]));
    // The answers people read (label, shown value) ride along: the chat shows them instead of the JSON.
    const answers = !form ? [] : form.answers ? form.answers() : form.fields.map(f => [f.label, f.text()]).filter(([, t]) => t);
    b.opts.onAction?.({ message: ev.humanFriendlyMessage, form: ev.formName || null, values, answers, context: ev.params?.context });
    lock(b.el); // a submitted form is answered (a row of buttons alone stays usable)
  }

  // A submitted form (or one whose turn has passed): its inputs and buttons stop working, still showing the answers.
  // Chips / OptionCards are buttons with a radio/checkbox role, so they count as fields too.
  const FIELDS = 'input, textarea, select, [role=radio], [role=checkbox]';
  const blocks = new WeakMap();
  function lock(el) {
    const b = blocks.get(el);
    if (!b || b.locked || !el.querySelector(FIELDS)) return;
    b.locked = true;
    el.classList.add('oui-locked');
    el.querySelectorAll('input, textarea, select, button:not(.oui-chart-toggle, .oui-tab, .oui-carousel-btn, .oui-img-expand, .oui-gallery-tile)').forEach(c => {
      c.disabled = true;
      if (c.matches('.oui-btn')) c.title = 'Already submitted';
    });
  }

  // One ```openui block: its own runtime (store, actions) and element.
  function mount(src, opts = {}) {
    const el = h('div', 'oui-block'), b = { el, opts, forms: new Map(), locked: false, view: null, src: String(src) };
    blocks.set(el, b);
    // A runtime/render throw on one block must not abort the caller's whole
    // chat-flow render: show the error (and the source) instead of a blank block.
    try {
      const rt = O.createRendererRuntime({ library: O.library, callbacks: () => ({ onAction: ev => onAction(b, ev), onError: err => console.warn('[openui]', err) }) });
      rt.mount();
      const { view, tree } = rt.render(b.src, false);
      rt.commit();
      b.view = view;
      if (tree.root) el.append(build(tree.root, { view, opts, block: b, formName: undefined, form: null }));
      else el.append(errorBox(new Error('No root component in program'), b.src));
    } catch (e) { console.warn('[openui]', e); el.append(errorBox(e, b.src)); }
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

  // ── Charts (a TerminalVibe drawing of OpenUI's Bar, Line, Area, HorizontalBar, Radar, Pie, Radial, SingleStackedBar and
  // Scatter charts) ──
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
  // A horizontal bar from x0 to x1 (top y, thickness hh): rounded data end only, square at the baseline.
  function hbarPath(y, hh, x0, x1, round = true) {
    const s = x1 >= x0 ? 1 : -1, r = round ? Math.min(4, hh / 2, Math.abs(x1 - x0)) : 0;
    return `M${x0},${y}H${x1 - s * r}Q${x1},${y} ${x1},${y + r}V${y + hh - r}Q${x1},${y + hh} ${x1 - s * r},${y + hh}H${x0}Z`;
  }
  // An arc stroke on a circle from angle a0 to a1 (radians, clockwise from 12 o'clock).
  const arcPath = (cx, cy, r, a0, a1) => {
    const pt = a => `${(cx + r * Math.sin(a)).toFixed(2)},${(cy - r * Math.cos(a)).toFixed(2)}`;
    return `M${pt(a0)}A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${pt(a1)}`;
  };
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
    el.append(toggle, legend);
    // Axis titles: the value/y title above the plot, the x title centered under it.
    if (p.yLabel) el.append(h('div', 'oui-chart-axis oui-chart-axis-y', str(p.yLabel)));
    el.append(plot);
    if (p.xLabel) el.append(h('div', 'oui-chart-axis oui-chart-axis-x', str(p.xLabel)));
    el.append(table);
    const type = p.type, isPie = type === 'pie' || type === 'donut';
    const stacked = !!p.stacked && (type === 'bar' || type === 'area' || type === 'hbar');
    const NAMES = { bar: 'Bar', line: 'Line', area: 'Area', pie: 'Pie', donut: 'Donut', hbar: 'Horizontal bar', radar: 'Radar', radial: 'Radial', stackbar: 'Stacked bar', scatter: 'Scatter' };
    const data = {
      labels: (Array.isArray(p.labels) ? p.labels : []).map(str),
      series: (p.series || []).slice(0, 8).map(s => ({ name: str(s.name), values: (Array.isArray(s.values) ? s.values : []).map(v => v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v)) })),
      datasets: (p.datasets || []).slice(0, 8),
    };
    const nl = data.labels.length, ns = Math.max(1, data.series.length);
    // Heights that follow the data: a row per category for horizontal bars, one thin bar, a square-ish radar or ring.
    const height = type === 'hbar' ? 4 + nl * (stacked ? 28 : ns * 10 + (ns - 1) * 2 + 14) + 22
      : type === 'stackbar' ? 28 : type === 'radar' ? 300 : type === 'radial' ? 240 : isPie && p.semi ? 170
      : Math.max(120, Math.min(480, Number(p.height) || 220));
    let width = 0;
    // One formatter per mode for the chart's lifetime: constructing an
    // Intl.NumberFormat per tick/bg label (draws run on every resize) costs
    // more than the formatting itself.
    const fmtCache = {};
    const fmt = (v, compact) => v == null ? '–' : (fmtCache[compact] ||= new Intl.NumberFormat(undefined, compact ? { notation: 'compact', maximumFractionDigits: 1 } : { maximumFractionDigits: 2 })).format(v);
    function drawTable() {
      const t = h('table', 'thr-table'), head = h('tr');
      const cell = (tag, text, num) => { const td = h(tag, '', text); if (num) td.style.textAlign = 'right'; return td; };
      const thead = h('thead'), tbody = h('tbody');
      if (type === 'scatter') {
        const z = data.datasets.some(d => d.points.some(q => q.z != null));
        head.append(cell('th', ''), cell('th', str(p.xLabel) || 'x', true), cell('th', str(p.yLabel) || 'y', true), ...(z ? [cell('th', 'Size', true)] : []));
        data.datasets.forEach(d => d.points.forEach(q => { const tr = h('tr'); tr.append(cell('td', d.name), cell('td', fmt(q.x), true), cell('td', fmt(q.y), true), ...(z ? [cell('td', fmt(q.z), true)] : [])); tbody.append(tr); }));
      } else {
        head.append(cell('th', ''), ...data.series.map(s => cell('th', s.name || 'Value', true)));
        data.labels.forEach((l, i) => { const tr = h('tr'); tr.append(cell('td', l), ...data.series.map(s => cell('td', fmt(s.values[i]), true))); tbody.append(tr); });
      }
      thead.append(head);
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
        const item = h('span', 'oui-chart-key'), mark = h('span', `oui-chart-swatch oui-chart-swatch-${type === 'line' || type === 'radar' ? 'line' : type === 'scatter' ? 'dot' : 'bar'}`);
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
    // Vertically it stays inside the visible area (opts.visibleArea: the chat's history above its floating composer, else
    // the window): above the pointer when it fits there, else below, then pushed up or down to stay clear of both edges.
    let ptr = null;
    function placeTip(x, W = plot.clientWidth) {
      const [px, py] = ptr || [x, null], tw = tip.offsetWidth, th = tip.offsetHeight, pr = plot.getBoundingClientRect();
      tip.style.left = `${px + 12 + tw > W ? Math.max(0, px - 12 - tw) : Math.max(0, px + 12)}px`;
      const area = blocks.get(el.closest('.oui-block'))?.opts.visibleArea?.(el) || { top: 0, bottom: innerHeight };
      let top = Math.max(area.top, 0), bottom = Math.min(area.bottom, innerHeight);
      // A box around the chart that clips (a card, a carousel's track) cuts the tooltip at its edges: stay inside it too.
      for (let a = el.parentElement; a && !a.classList.contains('oui-block'); a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const r = a.getBoundingClientRect();
        top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom);
      }
      const lo = top - pr.top + 4, hi = bottom - pr.top - 4 - th;
      const want = py == null ? 4 : py - th - 12 >= lo ? py - th - 12 : py + 12;
      tip.style.top = `${Math.max(lo, Math.min(hi, want))}px`;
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
      // A half pie (semiCircular) sweeps the top half, its flat edge at the bottom.
      const semi = !!p.semi, r = semi ? Math.min(H - 8, W / 2) - 8 : Math.min(H, W) / 2 - 8, ri = type === 'donut' ? r * 0.6 : 0, cx = W / 2, cy = semi ? H - 4 : H / 2;
      const svg = sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'oui-chart-svg', role: 'img', tabindex: '0',
        'aria-label': `${NAMES[type]} chart across ${items.length} ${items.length === 1 ? 'part' : 'parts'}. Use the arrow keys or the table for values.` });
      let a = semi ? -Math.PI / 2 : 0;
      const sweep = semi ? Math.PI : Math.PI * 2;
      const slices = items.map((x, i) => {
        const a0 = a, a1 = (a += x.v / total * sweep), mid = (a0 + a1) / 2, rm = (r + ri) / 2 || r / 2;
        const d = items.length === 1 && !semi ? `M${cx},${cy - r}A${r},${r} 0 1 1 ${cx - 0.01},${cy - r}Z` + (ri ? `M${cx},${cy - ri}A${ri},${ri} 0 1 0 ${cx - 0.01},${cy - ri}Z` : '') : slicePath(cx, cy, r, ri, a0, a1);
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
    // Stacks: each series' running total above (or below) the ones before it, positives and negatives apart.
    function stackOf() {
      const n = data.labels.length, up = Array(n).fill(0), down = Array(n).fill(0);
      return data.series.map(s => data.labels.map((_, i) => {
        const v = s.values[i] || 0, base = v < 0 ? down[i] : up[i];
        if (v < 0) down[i] += v; else up[i] += v;
        return [base, base + v];
      }));
    }
    const svgFor = (W, H, label) => sv('svg', { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: 'oui-chart-svg', role: 'img', tabindex: '0',
      'aria-label': `${label}. Use the arrow keys or the table for values.` });
    // One shortened label: k characters at 6.5px each, "…" past that (the tooltip and table have the full text).
    const clip = (l, px) => { const k = Math.max(1, Math.floor(px / 6.5)); return l.length <= k ? l : l.slice(0, Math.max(1, k - 1)) + '…'; };
    // Categories down the left, values along the bottom; grouped bars sit side by side in a row, stacked ones in one bar.
    function drawHBar(W, H, colors) {
      const { labels, series } = data, n = labels.length, m = series.length;
      drawLegend(series.map((s, i) => ({ name: s.name, color: colors[i] })));
      const stack = stacked && stackOf();
      const all = stack ? stack.flat(2) : series.flatMap(s => s.values.slice(0, n)).filter(v => v != null);
      if (!n || !all.length) return;
      const sc = niceScale(Math.min(0, ...all), Math.max(0, ...all), W < 360 ? 3 : 4), compact = Math.max(Math.abs(sc.lo), Math.abs(sc.hi)) >= 10000;
      const labelW = Math.min(W * 0.4, Math.max(...labels.map(l => l.length)) * 6.5 + 4), left = labelW + 12, right = 16, top = 4, bottom = 22;
      const pw = Math.max(10, W - left - right), rowH = (H - top - bottom) / n, bh = stack ? 16 : 10;
      const x = v => left + (v - sc.lo) / (sc.hi - sc.lo) * pw, x0 = x(Math.max(sc.lo, Math.min(0, sc.hi)));
      const svg = svgFor(W, H, `${stack ? 'Stacked horizontal bar' : 'Horizontal bar'} chart of ${series.map(s => s.name).filter(Boolean).join(', ') || 'values'} over ${n} ${n === 1 ? 'category' : 'categories'}`);
      sc.ticks.forEach(t => {
        sv('line', { x1: x(t), x2: x(t), y1: top, y2: H - bottom, class: t === 0 ? 'oui-chart-base' : 'oui-chart-grid' }, svg);
        sv('text', { x: x(t), y: H - 6, class: 'oui-chart-tick', 'text-anchor': 'middle' }, svg).textContent = fmt(t, compact);
      });
      const groups = [];
      labels.forEach((l, i) => {
        const ry = top + rowH * i, g = sv('g', { class: 'oui-chart-group' }, svg);
        sv('text', { x: left - 10, y: ry + rowH / 2 + 4, class: 'oui-chart-tick oui-chart-cat', 'text-anchor': 'end' }, svg).textContent = clip(l, labelW);
        if (stack) {
          const outer = sign => stack.findLastIndex(s => Math.sign(s[i][1] - s[i][0]) === sign), topUp = outer(1), topDown = outer(-1);
          stack.forEach((s, k) => {
            const [b, t] = s[i];
            if (b === t) return;
            const dir = t > b ? 1 : -1, isOuter = k === (dir > 0 ? topUp : topDown);
            const xb = x(b) + (b ? dir : 0), xt = x(t) - (isOuter ? 0 : dir);
            if (Math.abs(xt - xb) >= 0.5) sv('path', { d: hbarPath(ry + (rowH - bh) / 2, bh, xb, xt, isOuter), fill: colors[k] }, g);
          });
        } else {
          const gh = m * bh + (m - 1) * 2;
          series.forEach((s, k) => { const v = s.values[i]; if (v != null) sv('path', { d: hbarPath(ry + (rowH - gh) / 2 + k * (bh + 2), bh, x0, x(v)), fill: colors[k] }, g); });
        }
        groups.push(g);
      });
      const show = i => {
        groups.forEach((g, k) => g.classList.toggle('hover', k === i));
        const rows = series.map((s, k) => [colors[k], fmt(s.values[i]), s.name]);
        if (stack && m > 1) rows.push(['transparent', fmt(series.reduce((a, s) => a + (s.values[i] || 0), 0)), 'Total']);
        showTip(labels[i], rows, left + pw / 2, W);
      };
      const go = bindHover(svg, n, show, () => { tip.hidden = true; groups.forEach(g => g.classList.remove('hover')); });
      labels.forEach((_, i) => sv('rect', { x: 0, y: top + rowH * i, width: W, height: rowH, class: 'oui-chart-hit' }, svg).addEventListener('pointerenter', () => go(i)));
      plot.prepend(svg);
    }
    // Spokes per label, rings at the scale's ticks, one translucent polygon per series; hovering a spoke lists every series.
    function drawRadar(W, H, colors) {
      const { labels, series } = data, n = labels.length;
      drawLegend(series.map((s, i) => ({ name: s.name, color: colors[i] })));
      const all = series.flatMap(s => s.values.slice(0, n)).filter(v => v != null);
      if (n < 3 || !all.length) return;
      const sc = niceScale(0, Math.max(...all), 4), labelW = Math.min(110, Math.max(...labels.map(l => l.length)) * 6.5);
      const r = Math.max(30, Math.min(W / 2 - labelW - 12, H / 2 - 22)), cx = W / 2, cy = H / 2, ang = i => i / n * Math.PI * 2;
      const pt = (i, v) => [cx + r * (v - sc.lo) / (sc.hi - sc.lo) * Math.sin(ang(i)), cy - r * (v - sc.lo) / (sc.hi - sc.lo) * Math.cos(ang(i))];
      const svg = svgFor(W, H, `Radar chart of ${series.map(s => s.name).filter(Boolean).join(', ') || 'values'} across ${n} axes`);
      sc.ticks.slice(1).forEach(t => sv('path', { d: labels.map((_, i) => `${i ? 'L' : 'M'}${pt(i, t).map(c => c.toFixed(1)).join(',')}`).join('') + 'Z', fill: 'none', class: 'oui-chart-grid' }, svg));
      const spokes = labels.map((l, i) => {
        const [ex, ey] = pt(i, sc.hi), s = Math.sin(ang(i));
        const line = sv('line', { x1: cx, y1: cy, x2: ex, y2: ey, class: 'oui-chart-grid' }, svg);
        sv('text', { x: cx + (r + 10) * s, y: cy - (r + 10) * Math.cos(ang(i)) + 4, class: 'oui-chart-tick', 'text-anchor': Math.abs(s) < 0.2 ? 'middle' : s > 0 ? 'start' : 'end' }, svg).textContent = clip(l, labelW);
        return line;
      });
      series.forEach((s, k) => {
        const pts = labels.map((_, i) => pt(i, s.values[i] ?? 0));
        sv('path', { d: pts.map((q, i) => `${i ? 'L' : 'M'}${q[0].toFixed(1)},${q[1].toFixed(1)}`).join('') + 'Z', fill: colors[k], 'fill-opacity': 0.15, stroke: colors[k], 'stroke-width': 2, 'stroke-linejoin': 'round' }, svg);
        pts.forEach(q => sv('circle', { cx: q[0], cy: q[1], r: 3, fill: colors[k], class: 'oui-chart-dot' }, svg));
      });
      const show = i => {
        spokes.forEach((l, k) => l.setAttribute('class', k === i ? 'oui-chart-cross' : 'oui-chart-grid'));
        showTip(labels[i], series.map((s, k) => [colors[k], fmt(s.values[i]), s.name]), pt(i, sc.hi)[0], W);
      };
      const go = bindHover(svg, n, show, () => { tip.hidden = true; spokes.forEach(l => l.setAttribute('class', 'oui-chart-grid')); });
      labels.forEach((_, i) => {
        const a0 = ang(i) - Math.PI / n, a1 = ang(i) + Math.PI / n, R = r + 24;
        sv('path', { d: slicePath(cx, cy, R, 0, a0, a1), class: 'oui-chart-hit' }, svg).addEventListener('pointerenter', () => go(i));
      });
      plot.prepend(svg);
    }
    // One ring per label (outermost first) on a hairline track; each arc's length is its share of the largest value.
    function drawRadial(W, H, colors) {
      const values = data.series[0]?.values || [], items = data.labels.map((label, i) => ({ label, v: values[i] ?? 0 })).filter(x => x.v >= 0).slice(0, 8);
      const max = Math.max(0, ...items.map(x => x.v));
      if (!items.length || !max) return;
      drawLegend(items.map((x, i) => ({ name: x.label, color: colors[i], note: fmt(x.v) })));
      const R = Math.min(W, H) / 2 - 4, n = items.length, tw = Math.max(4, Math.min(14, (R * 0.65) / n - 4)), cx = W / 2, cy = H / 2;
      const svg = svgFor(W, H, `Radial chart across ${n} ${n === 1 ? 'part' : 'parts'}`);
      const rings = items.map((x, i) => {
        const r = R - tw / 2 - i * (tw + 4), frac = x.v / max, g = sv('g', { class: 'oui-chart-group' }, svg);
        sv('circle', { cx, cy, r, fill: 'none', 'stroke-width': tw, class: 'oui-chart-track' }, g);
        if (frac > 0) sv(frac >= 0.999 ? 'circle' : 'path', frac >= 0.999 ? { cx, cy, r, fill: 'none', stroke: colors[i], 'stroke-width': tw }
          : { d: arcPath(cx, cy, r, 0, frac * Math.PI * 2), fill: 'none', stroke: colors[i], 'stroke-width': tw, 'stroke-linecap': 'round' }, g);
        const hit = sv('circle', { cx, cy, r, fill: 'none', stroke: 'transparent', 'stroke-width': tw + 4, class: 'oui-chart-ring-hit' }, g);
        hit.addEventListener('pointerenter', () => go(i));
        return g;
      });
      const show = i => { rings.forEach((g, k) => g.classList.toggle('hover', k === i)); showTip(items[i].label, [[colors[i], fmt(items[i].v), '']], cx, W); };
      const go = bindHover(svg, n, show, () => { tip.hidden = true; rings.forEach(g => g.classList.remove('hover')); });
      plot.prepend(svg);
    }
    // A single bar split into its parts (2px surface gaps), rounded only at its two ends.
    function drawStackBar(W, H, colors) {
      const values = data.series[0]?.values || [];
      let items = data.labels.map((label, i) => ({ label, v: values[i] })).filter(x => x.v > 0);
      if (items.length > 8) items = [...items.slice(0, 7), { label: 'Other', v: items.slice(7).reduce((a, x) => a + x.v, 0) }];
      const total = items.reduce((a, x) => a + x.v, 0);
      if (!total) return;
      const pct = v => `${+(v / total * 100).toFixed(1)}%`;
      drawLegend(items.map((x, i) => ({ name: x.label, color: colors[i], note: pct(x.v) })));
      const svg = svgFor(W, H, `Stacked bar across ${items.length} ${items.length === 1 ? 'part' : 'parts'}`), bh = 20, y = (H - bh) / 2;
      const id = `oui-clip-${++uid}`, clipEl = sv('clipPath', { id }, sv('defs', {}, svg));
      sv('rect', { x: 0, y, width: W, height: bh, rx: 4 }, clipEl);
      const g = sv('g', { 'clip-path': `url(#${id})` }, svg);
      let x = 0;
      const segs = items.map((it, i) => {
        const w = it.v / total * W, seg = sv('rect', { x: x + (i ? 1 : 0), y, width: Math.max(0.5, w - (i ? 1 : 0) - (i < items.length - 1 ? 1 : 0)), height: bh, fill: colors[i], class: 'oui-chart-slice' }, g);
        seg.dataset.mid = String(x + w / 2); x += w;
        seg.addEventListener('pointerenter', () => go(i));
        return seg;
      });
      const show = i => { segs.forEach((s, k) => s.classList.toggle('hover', k === i)); showTip(items[i].label, [[colors[i], fmt(items[i].v), pct(items[i].v)]], Number(segs[i].dataset.mid), W); };
      const go = bindHover(svg, items.length, show, () => { tip.hidden = true; segs.forEach(s => s.classList.remove('hover')); });
      plot.prepend(svg);
    }
    // Numeric x and y scales fitted to the data; a point's optional z sets its size (3–12px radius).
    function drawScatter(W, H, colors) {
      const sets = data.datasets.filter(d => d.points.length), pts = sets.flatMap((d, k) => d.points.map(q => ({ ...q, k, name: d.name })));
      drawLegend(sets.map((d, i) => ({ name: d.name, color: colors[i] })));
      if (!pts.length) return;
      const xs = niceScale(Math.min(...pts.map(q => q.x)), Math.max(...pts.map(q => q.x)), W < 360 ? 3 : 4), ys = niceScale(Math.min(...pts.map(q => q.y)), Math.max(...pts.map(q => q.y)));
      const zs = pts.map(q => q.z).filter(v => v != null), zlo = Math.min(...zs), zhi = Math.max(...zs);
      const yText = ys.ticks.map(t => fmt(t, Math.abs(ys.hi) >= 10000)), left = Math.max(...yText.map(t => t.length)) * 6.5 + 12, top = 8, right = 12, bottom = 24;
      const pw = Math.max(10, W - left - right), ph = H - top - bottom;
      const X = v => left + (v - xs.lo) / (xs.hi - xs.lo) * pw, Y = v => top + ph - (v - ys.lo) / (ys.hi - ys.lo) * ph;
      const svg = svgFor(W, H, `Scatter chart of ${sets.map(d => d.name).filter(Boolean).join(', ') || 'points'}, ${pts.length} points`);
      ys.ticks.forEach((t, k) => {
        sv('line', { x1: left, x2: W - right, y1: Y(t), y2: Y(t), class: 'oui-chart-grid' }, svg);
        sv('text', { x: left - 8, y: Y(t) + 4, class: 'oui-chart-tick', 'text-anchor': 'end' }, svg).textContent = yText[k];
      });
      xs.ticks.forEach(t => {
        sv('line', { x1: X(t), x2: X(t), y1: top, y2: top + ph, class: 'oui-chart-grid' }, svg);
        sv('text', { x: X(t), y: H - 6, class: 'oui-chart-tick', 'text-anchor': 'middle' }, svg).textContent = fmt(t, Math.abs(xs.hi) >= 10000);
      });
      // Keyboard order: left to right.
      const order = pts.map((q, i) => i).sort((a, b) => pts[a].x - pts[b].x || pts[a].y - pts[b].y);
      const dots = pts.map((q, i) => {
        const rr = q.z != null && zhi > zlo ? 3 + 9 * Math.sqrt((q.z - zlo) / (zhi - zlo)) : q.z != null ? 6 : 4;
        const c = sv('circle', { cx: X(q.x), cy: Y(q.y), r: rr, fill: colors[q.k], 'fill-opacity': 0.8, class: 'oui-chart-point' }, svg);
        c.addEventListener('pointerenter', () => go(order.indexOf(i)));
        return c;
      });
      const show = j => {
        const i = order[j], q = pts[i];
        dots.forEach((d, k) => d.classList.toggle('hover', k === i));
        showTip(q.name || 'Point', [[colors[q.k], fmt(q.x), str(p.xLabel) || 'x'], [colors[q.k], fmt(q.y), str(p.yLabel) || 'y'], ...(q.z != null ? [[colors[q.k], fmt(q.z), 'size']] : [])], X(q.x), W);
      };
      const go = bindHover(svg, pts.length, show, () => { tip.hidden = true; dots.forEach(d => d.classList.remove('hover')); });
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
      const special = { pie: drawPie, donut: drawPie, hbar: drawHBar, radar: drawRadar, radial: drawRadial, stackbar: drawStackBar, scatter: drawScatter }[type];
      if (special) return special(width, height, colors);
      drawLegend(data.series.map((s, i) => ({ name: s.name, color: colors[i] })));
      const { labels, series } = data, n = labels.length;
      const stack = stacked && stackOf();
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
    // Skip while detached: blocks are cached by the app and re-attached on
    // later renders, so the observer must survive detachment (it just must
    // not redraw a detached chart at width 0 and lose its real size).
    const chartRo = new ResizeObserver(() => {
      if (!plot.isConnected) return;
      if (plot.clientWidth !== width) draw();
    });
    chartRo.observe(plot);
    return el;
  }

  window.OpenUIView = { isProgram, mount, lock, answer };
})();
