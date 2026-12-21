// Raw HTML in replies renders from a safe set of tags; scripts, handlers and stray closing tags never reach the chat.
// Pass a .png path (and a width, --light, --expanded) to save a screenshot of html-sample.md, which uses every supported tag.
const fs = require('fs'), path = require('path');
if (!process.versions.electron) {
  const r = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox', ...process.argv.slice(2)], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } });
  process.exit(r.status ?? 1);
}
const { app, BrowserWindow } = require('electron');
const root = path.join(__dirname, '..'), shot = process.argv.find(a => a.endsWith('.png')), light = process.argv.includes('--light');
setTimeout(() => app.exit(1), 20000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: Number(process.argv.find(a => /^\d+$/.test(a))) || 760, height: 2300, webPreferences: { backgroundThrottling: false, offscreen: true } });
  await win.loadURL('about:blank');
  for (const file of ['vendor/tailwind.css', 'style.css', 'workspace.css', 'workspace-late.css']) await win.webContents.insertCSS(fs.readFileSync(path.join(root, file), 'utf8'));
  const font = (dir, css) => css.replace(/url\(["']?([^"')]+\.woff2)[^)]*\)/g, (_, f) => `url(data:font/woff2;base64,${fs.readFileSync(path.join(root, dir, f)).toString('base64')})`);
  await win.webContents.insertCSS(font('vendor/lucide', fs.readFileSync(path.join(root, 'vendor/lucide/icons.css'), 'utf8')));
  await win.webContents.executeJavaScript(fs.readFileSync(path.join(root, 'vendor/highlight.min.js'), 'utf8') + ';window.hljs = hljs; 0');
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const part = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
  console.log(await win.webContents.executeJavaScript(`(async () => {
    const check = (ok, msg) => { if (!ok) throw Error(msg); };
    const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _faviconRev = 0, curChat = () => null, chatCwd = () => '', chatLinkPath = path => ({ path }), linkIconHtml = () => '', SHELL_FENCE = /^(sh|bash)$/, _hlFenceCache = new Map(), HL_AUTO = [];
    const ensureOpenUI = () => {}, shellQuote = s => s;
    ${part('  function hlFence(', '  // ── Lazy vendor libraries').replace('ensureHljs()', '0')}
    ${part('  function mdFromDom(', '  const toolIcon =')}
    document.body.className = 'roundless';
    if (${light}) { document.documentElement.dataset.colorScheme = 'light'; document.documentElement.style.cssText = '--bg:#ffffff;--fg:#1f2430;--accent:#4f5fd6;color-scheme:light'; }
    document.body.innerHTML = '<div id="sbr-thread"><div class="thr-flow"><div class="thr-msg assistant"><div class="thr-msg-text"></div><div class="after"></div></div></div></div>';
    const box = document.querySelector('.thr-msg-text');
    const show = (md, html) => { box.innerHTML = mdLite(md, html); return box; };
    const $ = sel => box.querySelector(sel);

    show('<b>bold</b> H<sub>2</sub>O <kbd>Ctrl</kbd> <i>it</i> a&nbsp;b &copy; &lt;b&gt;');
    check($('strong').textContent === 'bold' && $('sub') && $('kbd') && $('em') && box.textContent.endsWith('a\\u00a0b © <b>'), 'Inline tags and entities: ' + box.innerHTML);
    show('<details>\\n<summary>More</summary>\\n\\n- **one**\\n- two\\n\\n\`\`\`js\\nlet a = "<b>";\\n\`\`\`\\n</details>\\n\\nAfter');
    check($('details.oui-acc > summary.oui-acc-head > span') && $('details > ul strong') && $('details pre').textContent === 'let a = "<b>";' && !$('details').textContent.includes('After') && box.textContent.endsWith('After'), 'Markdown inside details: ' + box.innerHTML);
    show('<table>\\n  <tr>\\n    <th>N</th>\\n    <td align="right">5</td><td>6</td>\\n  </tr>\\n</table>');
    check($('table.thr-table tbody tr').children.length === 3 && box.textContent === 'N56' && $('td').style.textAlign === 'right', 'HTML table: ' + box.innerHTML);
    show('| a | b |\\n|---|---|\\n| x<br>y | <span title="q">z</span> |');
    check($('td br') && box.querySelectorAll('.thr-table-wrap').length === 1 && $('.thr-table-copy').dataset.md.includes('x<br>y | <span title="q">z</span>'), 'Tags in a markdown table: ' + box.innerHTML);
    show('| # | Issue |\\n|---|---|\\n| 10 | ' + 'long words '.repeat(60) + '|\\n| [#12](https://a.b) | x |');
    check([...box.querySelectorAll('tr > :first-child')].every(c => { const r = document.createRange(); r.selectNodeContents(c); return r.getBoundingClientRect().height < 24; }), 'A short column keeps its words whole');
    show('<p>\\n  wrapped\\n  text\\n</p>\\n\\none<br>\\ntwo\\nthree');
    check($('p').textContent === 'wrapped text' && box.textContent === 'wrapped textonetwo\\nthree', 'Whitespace: ' + JSON.stringify(box.innerHTML));
    show('<a href="https://example.com/a">https://example.com</a> <a href="#x">top</a>');
    check(box.querySelectorAll('a').length === 2 && $('.thr-link').dataset.href === 'https://example.com/a' && $('.thr-link').draggable === true && box.textContent === 'https://example.com top', 'Links: ' + box.innerHTML);
    show('[docs](https://example.com/b) and https://example.com/c');
    check(box.querySelectorAll('.thr-link').length === 2 && [...box.querySelectorAll('.thr-link')].every(a => a.draggable && a.dataset.href), 'Markdown links are draggable: ' + box.innerHTML);
    show('<pre>\\na <b>x</b>\\n\\n  c</pre>');
    check($('pre').textContent === 'a x\\n\\n  c', 'pre keeps its lines');
    const fence = show('\`\`\`js\\nlet a;\\n\`\`\`').innerHTML;
    check(show('<pre><code class="language-js">let a;\\n</code></pre>').innerHTML === fence && $('.thr-code-copy') && $('pre').dataset.label === 'js', 'A <pre> is the same code block as a fence: ' + box.innerHTML);
    // The highlighter loads after the first reply is drawn: its code gets colors and every open chat is redrawn.
    {
      let _flowSig = 'same', redrawn = [];
      const lib = window.hljs, thrTab = {}, snapTab = {}, curChat = () => thrTab, refreshThreadFlow = (tab, surface) => redrawn.push([tab, surface]);
      window.hljs = undefined; _hlFenceCache.clear(); _mdLiteCache.clear();
      show('\`\`\`tsx\\nimport x from "y";\\n\`\`\`');
      check(!$('.hljs-keyword'), 'Plain until the highlighter loads');
      const snap = document.createElement('div'); snap.className = 'thr-snapshot'; snap.innerHTML = '<div class="thr-flow" data-signature="same"></div>';
      snap.firstChild._ownerTab = snapTab; document.body.append(snap);
      window.hljs = lib;
      ${part('  function _onVendorWarm(', '  let _hljsWarm')}
      _onVendorWarm();
      check($('.hljs-keyword')?.textContent === 'import' && $('.hljs-string'), 'Late highlighter: ' + box.innerHTML);
      check(_flowSig === '' && !snap.firstChild.dataset.signature && redrawn.some(r => r[0] === snapTab && r[1] === snap) && redrawn.some(r => r[0] === thrTab), 'Open chats must redraw');
      snap.remove();
    }
    show('<svg width="20" height="20" viewBox="0 0 2 2"><circle r="1" fill="currentColor"/></svg>');
    await $('img').decode(); // valid SVG without an xmlns in the source

    // Text that only looks like HTML stays as written.
    const literal = 'Use <Button>, <your-name>, <script>x</script>, <iframe src="x"></iframe>, \\\\<b>, 1 <b and \`<div>\`';
    show(literal);
    check(box.textContent === literal.replaceAll('\`', '') && box.children.length === 1 && $('code').textContent === '<div>', 'Literal tags: ' + box.innerHTML);
    show('<b>mine</b> &amp;', false);
    check(box.textContent === '<b>mine</b> &amp;', 'A user message stays as typed');

    // Unsafe or unbalanced HTML.
    window.pwned = 0;
    for (const evil of [
      '<img src="https://127.0.0.1:1/x.png" onerror="pwned=1" alt="a&quot; onload=&quot;pwned=1">', '<img src="javascript:pwned=1" alt="no">',
      '<b onclick="pwned=1" onmouseover=pwned=1 id="sbr-thread" class="thr-actions">x</b>', '<a href="javascript:pwned=1">x</a>',
      '![a <b title=" onerror=pwned=1 x=">b</b>](https://127.0.0.1:1/y.png)', '$a<b title="\\" onclick=pwned=1">c$',
      '[<b title="\\' onclick=pwned=1 ">x</b>](https://a.b)', 'https://a.b/<b title="onclick=pwned=1">x</b>',
      '<svg onload="pwned=1"><script>pwned=1</script></svg>', '| a |\\n|---|\\n| <b title="onclick=pwned=1 x">y</b> |',
      '<b title="<img src=x onerror=pwned=1>">x</b>', '<table><td><img src=x onerror=pwned=1></table>',
    ]) {
      show(evil);
      for (const el of box.querySelectorAll('*')) for (const a of el.attributes)
        check(!/^on/.test(a.name) || a.value === "this.classList.add('failed')", 'Handler from ' + evil + ': ' + box.innerHTML);
      check(!$('script, [id], a[href]:not([href="#"]), .thr-actions'), 'Unsafe markup from ' + evil + ': ' + box.innerHTML);
      box.querySelectorAll('b, strong, a').forEach(el => el.click());
    }
    await new Promise(r => setTimeout(r, 200));
    check(!window.pwned, 'A handler ran');
    show('<div style="position:fixed;inset:0;margin-top:-50px;background:url(https://a.b/c) red;color:blue;border-radius:8px">x</div>');
    const st = $('div').style;
    check(!st.position && !st.inset && !st.marginTop && !st.backgroundImage.includes('url') && getComputedStyle($('div')).borderTopLeftRadius === '13px', 'Style filter: ' + box.innerHTML);

    // Inline styles come out in the design system.
    const look = (style, tag = 'div') => { show('<' + tag + ' style="' + style + '">x</' + tag + '>'); return box.querySelector('[data-md-fg], [data-md-bg], .oui-tag, ' + tag); };
    for (const [color, tone] of [['red', 'error'], ['#dc2626', 'error'], ['#f97316', 'warning'], ['#fef3c7', 'warning'], ['#4caf50', 'success'], ['#dcfce7', 'success'], ['#3b82f6', 'accent'], ['hsl(270 80% 60%)', 'accent'], ['var(--ui-error)', 'error'],
      ['#64748b', 'muted'], ['#888', 'muted'], ['#0f172a', 'neutral'], ['#fff', 'neutral'], ['transparent', '']]) check(mdTone(color) === tone, color + ' is ' + mdTone(color) + ', not ' + tone);
    let el = look('background:linear-gradient(90deg,#ef4444,#f00);color:#fff;box-shadow:0 4px 9px #000;font:bold 40px Arial;text-transform:uppercase;letter-spacing:2px;padding:30px 13px;margin:50px 0;gap:30px');
    check(el.dataset.mdBg === 'error' && !el.dataset.mdFg && !/gradient|shadow|Arial|uppercase|spacing/.test(el.outerHTML) && el.style.fontSize === '18px' && el.style.fontWeight === '600' && el.style.padding === '20px 12px' && el.style.marginTop === '24px' && el.style.rowGap === '16px' && el.style.borderRadius === '13px', 'Decoration, type and spacing: ' + el.outerHTML);
    el = look('border-left:4px solid #f59e0b;padding:12px');
    check(el.dataset.mdBg === 'warning' && !el.style.borderLeftWidth, 'A colored strip becomes a tone wash: ' + el.outerHTML);
    el = look('border:3px dashed #ccc;border-radius:50%');
    check(el.style.border === '1px solid var(--border)' && el.style.borderRadius === '50%' && el.style.cornerShape === 'round', 'Borders and circles: ' + el.outerHTML);
    show('<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px"><div style="border:1px solid;padding:8px">a</div><div>b</div><div>c</div><div>d</div></div>');
    const columns = width => { box.style.width = width + 'px'; return getComputedStyle($('div')).gridTemplateColumns.split(' ').length; };
    check(columns(900) === 3 && columns(320) === 2 && columns(200) === 1, 'Grid columns: ' + [900, 320, 200].map(columns));
    show('<div style="display:flex;gap:12px">' + '<div style="flex:1;padding:16px;border:1px solid">Card</div>'.repeat(3) + '</div>');
    const rows = width => { box.style.width = width + 'px'; return new Set([...$('div').querySelectorAll(':scope > div')].map(card => card.offsetTop)).size; };
    check(rows(700) === 1 && rows(320) === 2, 'Cards in a row wrap when narrow: ' + [700, 320].map(rows));
    box.style.width = '';
    check(look('background:#dcfce7;color:#166534;padding:2px 8px;border-radius:12px', 'span')?.matches('.oui-tag.oui-tone-success'), 'Badge: ' + box.innerHTML);
    check(!look('color:#4f46e5;font-size:40px', 'h2').style.length, 'Headings keep the app type: ' + box.innerHTML);
    show('<a href="https://a.b" style="background:#4f46e5;color:#fff;padding:9px">Go</a>');
    check($('.thr-link').matches('.oui-btn') && !$('.thr-link').style.length, 'Button link: ' + box.innerHTML);
    show('Text\\n\\n<details><summary>s</summary>x</details>\\n\\nText');
    check(parseFloat(getComputedStyle($('details')).marginTop) === 8 && parseFloat(getComputedStyle($('details')).marginBottom) === 8, 'A block between text keeps its air');
    const host = document.createElement('div');
    host.innerHTML = '<div class="msg">' + mdLite('</div></div><div>open <details><summary>s') + '</div><p class="end"></p>';
    check(host.children.length === 2 && host.lastChild.className === 'end', 'Unbalanced tags must stay in their message: ' + host.innerHTML);

    show('<h2>Title</h2>\\n<div>one</div><div>two</div>\\n<b>b</b> <i>i</i>');
    check(mdFromDom(box).trim() === '## Title\\n\\none\\n\\ntwo\\n\\n**b** *i*', 'Copy as markdown: ' + JSON.stringify(mdFromDom(box)));

    // Laid-out HTML opens on its own from a corner button; a plain note has none.
    show('<div style="background:#eee;padding:12px"><b>Note</b> text</div>');
    check(!$('.thr-html-expand'), 'A note needs no Expand button');
    show('<div style="max-width:300px;padding:16px;border:1px solid"><h3>Sales</h3><div style="display:flex"><div style="padding:8px;border:1px solid">a</div></div></div>');
    check(box.querySelectorAll('.thr-html-expand').length === 1 && $('.thr-html > .thr-html-expand') && !mdFromDom(box).includes('Expand'), 'Expand button: ' + box.innerHTML);
    {
      const bound = [], bindThreadFlowClicks = el => bound.push(el);
      ${part('  function openHtmlDialog(', "  // mdLite's output (or a copied")}
      let escaped = false;
      document.addEventListener('keydown', () => { escaped = true; }, { once: true });
      openHtmlDialog($('.thr-html'), null);
      const d = document.querySelector('#sbr-thread > dialog:modal'), copy = d.querySelector('.thr-msg-text > div');
      check(d.querySelector('.thr-html-title').textContent === 'Sales' && !copy.querySelector('.thr-h, .thr-html-expand') && copy.offsetWidth > 600 && bound.length === 1
        && ['paddingLeft', 'paddingBottom', 'marginLeft', 'borderLeftWidth'].every(p => getComputedStyle(copy)[p] === '0px'), 'Dialog: ' + d.innerHTML);
      d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      check(!escaped, 'Escape must not reach the chat (it can stop the agent)');
      d.querySelector('.thr-html-close').click();
      await new Promise(r => setTimeout(r, 300));
      check(!d.isConnected && $('.thr-html .thr-h'), 'Closing leaves the reply as it was');
      if (${process.argv.includes('--expanded')}) setTimeout(() => openHtmlDialog($('.thr-html'), null), 50);
    }
    show(${JSON.stringify(fs.readFileSync(path.join(__dirname, 'html-sample.md'), 'utf8'))});
    document.body.style.cssText = 'overflow:auto;padding:24px';
    await new Promise(r => setTimeout(r, 400));
    return 'PASS: safe HTML tags, details, tables, whitespace, links, svg, literal JSX, sanitizing, balancing and copying.';
  })()`));
  if (shot) {
    fs.writeFileSync(shot, (await win.webContents.capturePage()).toPNG());
    await win.webContents.executeJavaScript('scrollTo(0, 1e6); document.body.scrollTo(0, 1e6); new Promise(r => setTimeout(r, 200))');
    fs.writeFileSync(shot.replace('.png', '-2.png'), (await win.webContents.capturePage()).toPNG()); // the bottom
  }
  app.exit(0);
}).catch(err => { console.error(err); app.exit(1); });
