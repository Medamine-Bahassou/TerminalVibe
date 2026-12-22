// Chat diagrams: drawn in the hidden frame with the faster bundle, each SVG is the one mermaid's own bundle draws in the page.
// Also: one drawing per source, invalid diagrams fall back to code, and nothing is left behind in the page.
const path = require('path'), fs = require('fs'), os = require('os'), root = path.join(__dirname, '..');
if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE) {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  process.exit(require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], { stdio: 'inherit', env }).status ?? 1);
}
const { app, BrowserWindow } = require('electron'), assert = require('assert/strict'), { pathToFileURL } = require('url');
require('./build-mermaid.js');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-mermaid-'));
app.setPath('userData', path.join(dir, 'profile'));
app.on('quit', () => fs.rmSync(dir, { recursive: true, force: true }));
const src = fs.readFileSync(path.join(root, 'app.js'), 'utf8'), a = src.indexOf('  const _mermaidSvg = new Map();');
const code = src.slice(a, src.indexOf('  // KaTeX (~270KB', a));
const D = {
  flow: 'flowchart TD\n' + Array.from({ length: 20 }, (_, i) => `A${i}[Step number ${i}] -->|label ${i}| A${i + 1}{Check ${i}}\nA${i} --> B${i}(Other **bold** ${i})`).join('\n'),
  subgraph: 'flowchart LR\nsubgraph One\na-->b\nend\nsubgraph Two\nc-->d\nend\nb-->c\nclassDef hot fill:#f96,stroke:#333\nclass a hot',
  directive: '%%{init: {"theme":"forest","flowchart":{"curve":"stepAfter"}}}%%\nflowchart TD\na[One]-->b[Two]\na-->c[Three]',
  sequence: 'sequenceDiagram\nparticipant U as User\nU->>App: ask\nNote over App: thinking about it\nApp-->>DB: query\nloop Every minute\nDB->>App: rows\nend',
  class: 'classDiagram\nAnimal <|-- Duck\nAnimal : +int age\nAnimal: +isMammal()\nclass Duck{\n+String beak\n+swim()\n}',
  state: 'stateDiagram-v2\n[*] --> Still\nStill --> Moving\nMoving --> Crash\nCrash --> [*]',
  er: 'erDiagram\nCUSTOMER ||--o{ ORDER : places\nORDER ||--|{ LINE : contains\nCUSTOMER {\nstring name\nint id\n}',
  gantt: 'gantt\ntitle Plan\ndateFormat YYYY-MM-DD\nsection A\nTask one :a1, 2024-01-01, 30d\nTask two :after a1, 20d',
  pie: 'pie title Pets\n"Dogs" : 386\n"Cats" : 85', git: 'gitGraph\ncommit id:"a"\nbranch dev\ncommit id:"b"\ncheckout main\nmerge dev id:"m"',
  mindmap: 'mindmap\n  root((Center))\n    Ideas\n      One\n    Two', journey: 'journey\ntitle Day\nsection Work\nMake tea: 5: Me\nDo work: 1: Me, Cat',
  timeline: 'timeline\ntitle History\n2002 : LinkedIn\n2004 : Facebook : Google',
};
app.commandLine.appendSwitch('ozone-platform', 'headless');
app.whenReady().then(async () => {
  const file = path.join(dir, 'page.html'), base = pathToFileURL(root + '/').href;
  fs.writeFileSync(file, `<!doctype html><base href="${base}"><link rel="stylesheet" href="style.css"><link rel="stylesheet" href="workspace.css"><body class="roundless" style="display:block">text<b style="font-weight:500">m</b><b style="font-weight:600">s</b><div id="chat"></div>`);
  const win = new BrowserWindow({ show: false, width: 1200, height: 800, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(file);
  const out = await win.webContents.executeJavaScript(`(async () => { ${code}
    const D = ${JSON.stringify(D)}, chat = document.getElementById('chat'), wait = async () => { await _mermaidQueue; await new Promise(r => setTimeout(r, 20)); };
    const block = s => { const w = document.createElement('div'); w.className = 'thr-svg-wrap'; w.innerHTML = '<button class="thr-svg-toggle"></button><div class="thr-svg-preview thr-mermaid"></div>'; w.lastChild.dataset.src = s; chat.append(w); return w; };
    await Promise.all([...document.fonts].map(f => f.load()));
    const before = document.body.children.length;
    // Random ids and jitter must repeat for the comparison.
    const seed = w => { let n = 1; w.Math.random = () => (n = n * 16807 % 2147483647) / 2147483647; };
    const ours = {}, theirs = {};
    const lib = await loadMermaid(), frame = document.querySelector('iframe');
    for (const [k, s] of Object.entries(D)) { seed(frame.contentWindow); const w = block(s); renderMermaidBlocks(chat); await wait();
      ours[k] = _mermaidSvg.get(s).svg; if (!w.querySelector('img')) ours[k] = 'not shown'; }
    const drawn = _mermaidSeq;
    block(D.pie); renderMermaidBlocks(chat); const cached = !!chat.lastChild.querySelector('img');
    const twin = 'pie\\n"a" : 1'; block(twin); renderMermaidBlocks(chat); block(twin); renderMermaidBlocks(chat); await wait();
    const once = _mermaidSeq - drawn, both = [...chat.children].slice(-2).every(w => w.querySelector('img'));
    const bad = block('flowchart TD\\na--'); renderMermaidBlocks(chat); await wait();
    const fallback = bad.dataset.view === 'code' && !bad.querySelector('.thr-svg-toggle, .thr-mermaid');
    const extra = document.body.children.length - before;
    await new Promise((r, j) => { const s = document.createElement('script'); s.onload = r; s.onerror = j; s.src = 'node_modules/mermaid/dist/mermaid.min.js'; document.head.append(s); });
    window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark', htmlLabels: false, flowchart: { htmlLabels: false }, fontFamily: getComputedStyle(document.body).getPropertyValue('--ui-font') });
    let i = 0; for (const [k, s] of Object.entries(D)) { seed(window); theirs[k] = (await window.mermaid.render('thr-mermaid-' + ++i, s)).svg; }
    return { ours, theirs, cached, once, both, fallback, extra, fonts: [...frame.contentDocument.fonts].length };
  })()`);
  const differ = Object.keys(D).filter(k => out.ours[k] !== out.theirs[k]);
  for (const k of differ) { const [x, y] = [out.ours[k], out.theirs[k]]; let i = 0; while (x[i] === y[i]) i++; console.log(k, x.length, y.length, '\n ours  ', x.slice(i - 60, i + 80), '\n theirs', y.slice(i - 60, i + 80)); }
  assert.deepEqual(differ, [], 'same SVG as the untouched bundle');
  assert.ok(fs.readFileSync(path.join(root, 'vendor', 'mermaid.min.js'), 'utf8').includes('fastCopy'), 'the faster getConfig is in the bundle');
  assert.ok(out.cached, 'a drawn diagram shows again at once');
  assert.equal(out.once, 1, 'the same diagram is drawn once'); assert.ok(out.both);
  assert.ok(out.fallback, 'an invalid diagram shows its code');
  assert.equal(out.extra, 1, 'only the frame is added to the page');
  assert.ok(out.fonts > 0);
  console.log(`PASS: ${Object.keys(D).length} diagram types match mermaid's own output, drawn once each, with the code fallback`);
  app.exit(0);
}).catch(e => { console.error(e.message || e); app.exit(1); });
