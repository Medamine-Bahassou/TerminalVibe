#!/usr/bin/env node
// Hard-case mega-test for the browser-use corrections (see test-browser-serialized.js
// for the core minifier regression). Targets the fragile paths specifically:
//  - guest pages that define colliding globals (window.h / window.p / window.l,
//    as Draw.io's bundles do) — serialized snapshot/act/evaluate must not care
//  - a no-'unsafe-eval' CSP page — injected programs still run (CDP), page errors stay empty
//  - evaluate result serializer edges (circular, deep, bigint, DOM, pending promise...)
//  - binary upload round-trip (all 256 byte values) + multi-file drop
//  - SPA/full navigation invalidating the cached guest functions (read/act keep working)
//  - a busy-looping guest: evaluate times out with an actionable error, reload recovers
//  - disableDialogs surfaces: alert() cannot block, beforeunload behaviour recorded
//  - main-process handlers (vm-extracted): capturePage timeout/retry, evaluate unwrap/timeout
if (!process.versions.electron) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined };
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], { stdio: 'inherit', env });
  process.exit(result.status ?? 1);
}
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');
const { app, BrowserWindow, webContents } = require('electron');
const snapshot = require('../dist/browser-snapshot');
const actMod = require('../dist/browser-act');
const actOnBrowserPage = actMod;
const { browserEvalProgram } = actMod;
const root = path.join(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let win;
const timer = setTimeout(() => { console.error('Browser hard test timed out'); app.exit(1); }, 300000);

// ---------- B. main.js handlers via vm extraction (no guest needed) ----------
async function mainHandlerTests() {
  const mainSrc = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8');
  // Wiring consistency (found live via browser-use: evaluate died with "Unknown method"
  // because main.js dispatchAgentRequest's allowlist lacked it — the harness tests bypass
  // that layer). Every method delegate-mcp maps must be in BOTH dispatch allowlists, and
  // dispatchWithCapabilities must guard evaluate behind the browserEvaluate capability.
  {
    const serverSrc = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    const delegateSrc = fs.readFileSync(path.join(root, 'electron/delegate-mcp.js'), 'utf8');
    const allowOf = src => {
      const m = src.match(/\['list', 'launch'[^\]]*\]\.includes\(request\.method\)/);
      assert.ok(m, 'dispatch allowlist not found');
      return [...m[0].matchAll(/'([a-z-]+)'/g)].map(x => x[1]);
    };
    const mainAllow = allowOf(mainSrc), serverAllow = allowOf(serverSrc);
    const mapMatch = delegateSrc.match(/BROWSER_TOOL_MAP = \{([^}]*)\}/);
    assert.ok(mapMatch, 'BROWSER_TOOL_MAP not found');
    const mapped = [...mapMatch[1].matchAll(/:\s*'([a-z]+)'/g)].map(x => x[1]);
    assert.ok(mapped.includes('evaluate'), 'delegate-mcp does not map evaluate');
    for (const m of mapped) {
      assert.ok(mainAllow.includes(m), `main dispatch allowlist missing '${m}' (delegate-mcp maps it)`);
      assert.ok(serverAllow.includes(m), `server dispatch allowlist missing '${m}' (delegate-mcp maps it)`);
    }
    assert.ok((mainSrc.match(/will-prevent-unload/g) || []).length >= 2, 'main.js will-prevent-unload allowance missing (webview guests + native views)');
    const { dispatchWithCapabilities } = require('../electron/agent-control');
    const stub = caps => async req => req.method === 'list' ? { capabilities: caps } : { ok: req.method };
    await assert.rejects(
      () => dispatchWithCapabilities({ method: 'evaluate', params: {} }, stub({})),
      /lacks browserEvaluate/, 'evaluate not guarded by browserEvaluate capability');
    assert.deepEqual(
      await dispatchWithCapabilities({ method: 'evaluate', params: {} }, stub({ browserEvaluate: true })),
      { ok: 'evaluate' });
    console.log(' - dispatch wiring: delegate methods subset of main+server allowlists; evaluate capability guard ok');
  }
  const senderWc = { id: 1 };
  const loadSlice = (from, to, sandbox) => {
    const code = mainSrc.slice(mainSrc.indexOf(from), mainSrc.indexOf(to));
    assert.ok(code.length > 500, 'main.js slice not found: ' + from);
    vm.runInNewContext(code, sandbox, { filename: 'main-slice.js' });
    return sandbox;
  };
  // execGuest + browser:evaluate unwrap/timeout
  {
    const handlers = {};
    let behavior = 'ok';
    const fakeWc = {
      isDestroyed: () => false, on: () => {},
      executeJavaScript: async () => behavior === 'hang' ? new Promise(() => {})
        : behavior === 'error' ? { __tvError: 'Error: boom-main-stack\n    at guest (x.js:1:1)' }
        : { __tvOk: true, value: 42 },
    };
    const bviews = new Map([['v1', { webContents: fakeWc }]]);
    loadSlice('async function execGuest', '// Keys pressed inside a <webview>', {
      ipcMain: { handle: (n, f) => { handlers[n] = f; } },
      mainWindow: { webContents: senderWc }, bviews,
      require: p => p.includes('browser-snapshot') ? snapshot : actMod,
      setTimeout, clearTimeout, setInterval, clearInterval, console,
    });
    const ev = handlers['browser:evaluate'];
    assert.equal(typeof ev, 'function', 'browser:evaluate handler missing');
    assert.deepEqual(await ev({ sender: senderWc }, 'v1', '(async()=>{})()', 5000), { __tvOk: true, value: 42 });
    behavior = 'error';
    await assert.rejects(() => ev({ sender: senderWc }, 'v1', 'x', 5000), /boom-main-stack/, 'main evaluate did not unwrap __tvError');
    behavior = 'hang';
    const t0 = Date.now();
    await assert.rejects(() => ev({ sender: senderWc }, 'v1', 'x', 1500), /timed out after 1500ms/, 'main evaluate did not time out');
    assert.ok(Date.now() - t0 < 8000, 'main evaluate timeout took too long');
    console.log(' - main execGuest/evaluate: unwrap __tvError + timeout ok');
  }
  // browser:act waitUntil (WebContentsView path): builds the in-guest polling
  // program, validates the expression, unwraps __tvError.
  {
    const handlers = {};
    let lastProgram = '';
    let mode2 = 'ok';
    const fakeWc = {
      isDestroyed: () => false, on: () => {},
      executeJavaScript: async program => {
        lastProgram = String(program);
        if (lastProgram.includes('BOOMWAIT')) return { __tvError: 'Error: boom-wait\n    at guest (x.js:1:1)' };
        return mode2 === 'missing' ? { __tvOk: true, found: true, value: 'mv-ok' } : { __tvOk: true, found: false, timedOut: true };
      },
    };
    const bviews = new Map([['v1', { webContents: fakeWc }]]);
    const loadActSlice = req => {
      for (const k of Object.keys(handlers)) delete handlers[k];
      loadSlice("ipcMain.handle('browser:act'", "// Keys pressed inside a <webview>", {
        ipcMain: { handle: (n, f) => { handlers[n] = f; } },
        mainWindow: { webContents: senderWc }, bviews, webContents: { fromId: () => null },
        require: req, setTimeout, clearTimeout, console,
      });
    };
    loadActSlice(() => actMod);
    const actHandler = handlers['browser:act'];
    assert.equal(typeof actHandler, 'function', 'browser:act handler missing (slice)');
    const wres = await actHandler({ sender: senderWc }, 'v1', { phase: 'waitUntil', until: 'window.__ready && "mv-ok"', timeoutMs: 2000 });
    assert.deepEqual(wres, { __tvOk: true, found: false, timedOut: true });
    assert.ok(lastProgram.includes('window.__ready'), 'waitUntil program must inline the expression');
    assert.ok(lastProgram.includes('setTimeout'), 'waitUntil program must poll in-guest');
    await assert.rejects(() => actHandler({ sender: senderWc }, 'v1', { phase: 'waitUntil', until: '   ', timeoutMs: 100 }), /until expression/, 'waitUntil must validate the expression');
    await assert.rejects(() => actHandler({ sender: senderWc }, 'v1', { phase: 'waitUntil', until: 'BOOMWAIT', timeoutMs: 100 }), /boom-wait/, 'waitUntil must unwrap __tvError');
    loadActSlice(() => ({}));
    await assert.rejects(() => handlers['browser:act']({ sender: senderWc }, 'v1', { phase: 'waitUntil', until: 'true', timeoutMs: 100 }), /lacks waitFor until support/, 'waitUntil must name the missing builder');
    console.log(' - main browser:act waitUntil: program build + validation + __tvError unwrap ok');
  }
  // browser:capture timeout + UnknownViz retry + empty-frame rejection
  {
    const handlers = {};
    let mode = 'ok';
    let calls = 0;
    const img = (empty, w = 1600, h = 1200) => ({ isEmpty: () => empty, getSize: () => ({ width: w, height: h }), resize() { return this; }, toJPEG: () => mode === 'bufbytes' ? Buffer.from('jpegbytes') : 'jpegbytes', toPNG: () => 'pngbytes' });
    const fakeWc = {
      isDestroyed: () => false, on: () => {}, getZoomFactor: () => 1,
      executeJavaScript: async () => ({ w: 800, h: 600, dpr: 2 }),
      capturePage: async rect => {
        calls++;
        if (mode === 'hang') return new Promise(() => {});
        if (mode === 'flaky' && calls <= 2) throw new Error('UnknownVizError: surface swapped');
        if (rect) return img(false, rect.width * 2, rect.height * 2);
        return img(mode === 'empty');
      },
    };
    const bviews = new Map([['v1', { webContents: fakeWc }]]);
    loadSlice('function resolveAgentGuest', "// A browser tab's DevTools render", {
      ipcMain: { handle: (n, f) => { handlers[n] = f; }, on: () => {} },
      mainWindow: { webContents: senderWc }, bviews, webContents: { fromId: () => null },
      setTimeout, clearTimeout, setInterval, clearInterval, console,
    });
    const cap = handlers['browser:capture'];
    assert.equal(typeof cap, 'function', 'browser:capture handler missing');
    mode = 'ok'; calls = 0;
    const ok = await cap({ sender: senderWc }, { viewId: 'v1' }, {});
    assert.equal(ok.data, 'jpegbytes');
    // Coordinate contract: full guest viewport, explicit scale (image px per CSS px), dpr.
    // (Field-wise asserts: slice objects come from a vm realm, so deepStrictEqual prototypes differ.)
    assert.equal(ok.viewport.w, 800, 'capture viewport must be the full guest CSS viewport (w)');
    assert.equal(ok.viewport.h, 600, 'capture viewport must be the full guest CSS viewport (h)');
    assert.equal(ok.scale, 2, 'capture scale must be image/Css ratio');
    assert.equal(ok.dpr, 2, 'capture dpr missing');
    assert.equal(ok.coords.viewport.w, 800, 'coords.viewport.w');
    assert.equal(ok.coords.image.w, 1600, 'coords.image.w');
    assert.equal(ok.coords.image.h, 1200, 'coords.image.h');
    assert.equal(ok.coords.scale, 2, 'coords.scale');
    assert.equal(ok.coords.zoom, 1, 'coords.zoom');
    assert.equal(ok.coords.dpr, 2, 'coords.dpr');
    // Clipped capture: viewport stays FULL, clip echoed in CSS px, scale relative to clip.
    const clipped = await cap({ sender: senderWc }, { viewId: 'v1' }, { rect: { x: 10, y: 20, width: 100, height: 50 } });
    assert.equal(clipped.clipped, true, 'clipped flag missing');
    assert.equal(clipped.rect.x, 10, 'clip rect.x must echo in CSS px');
    assert.equal(clipped.rect.y, 20, 'clip rect.y must echo in CSS px');
    assert.equal(clipped.rect.width, 100, 'clip rect.width');
    assert.equal(clipped.rect.height, 50, 'clip rect.height');
    assert.equal(clipped.viewport.w, 800, 'clipped viewport must remain the full viewport (w)');
    assert.equal(clipped.viewport.h, 600, 'clipped viewport must remain the full viewport (h)');
    assert.equal(clipped.scale, 2, 'clipped scale must be relative to the clip');
    assert.equal(clipped.coords.rect.x, 10, 'coords.rect.x missing');
    assert.equal(clipped.coords.rect.width, 100, 'coords.rect.width missing');
    // Content-hash dedup: identical frame + sinceHash -> unchanged, no data payload.
    mode = 'bufbytes'; calls = 0;
    const hashed = await cap({ sender: senderWc }, { viewId: 'v1' }, {});
    assert.equal(typeof hashed.hash, 'string', 'capture hash missing');
    assert.equal(hashed.data, 'anBlZ2J5dGVz', 'bufbytes capture data wrong: ' + hashed.data);
    const deduped = await cap({ sender: senderWc }, { viewId: 'v1' }, { sinceHash: hashed.hash });
    assert.equal(deduped.unchanged, true, 'sinceHash dedup did not return unchanged');
    assert.equal(deduped.data, undefined, 'deduped capture still carried image data');
    assert.equal(deduped.hash, hashed.hash, 'deduped hash mismatch');
    mode = 'flaky'; calls = 0;
    const retried = await cap({ sender: senderWc }, { viewId: 'v1' }, {});
    assert.equal(retried.data, 'jpegbytes');
    assert.equal(calls, 3, 'capture did not retry UnknownVizError');
    mode = 'empty'; calls = 0;
    await assert.rejects(() => cap({ sender: senderWc }, { viewId: 'v1' }, {}), /no painted frame/);
    mode = 'hang'; calls = 0;
    const t0 = Date.now();
    await assert.rejects(() => cap({ sender: senderWc }, { viewId: 'v1' }, {}), /Screenshot timed out after 5000ms/);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed >= 4500 && elapsed < 8000, 'capture timeout elapsed ' + elapsed + 'ms');
    assert.ok(calls >= 4 && calls <= 6, 'a stuck capture must be asked again every second: ' + calls);
    console.log(' - main browser:capture: UnknownViz retry, empty-frame reject, stuck capture asked again, 5s timeout ok');
  }
  // Native view busy-guest recreation: healthy reload reloads in place; wedged guest is
  // destroyed and recreated at the same URL/bounds/visibility (reload() alone never runs).
  {
    const handlers = {};
    const instances = [];
    let wcSeq = 0;
    const makeWc = () => ({
      id: ++wcSeq, _busy: false, _destroyed: false, _url: '', closed: false, reloaded: false,
      isDestroyed() { return this._destroyed; },
      on: () => {}, once: () => {}, setWindowOpenHandler: () => {},
      getURL() { return this._url; },
      async executeJavaScript() { if (this._busy) return new Promise(() => {}); return 1; },
      loadURL(u) { this._url = u; return Promise.resolve(); },
      reload() { this.reloaded = true; },
      close() { this.closed = true; this._destroyed = true; },
      canGoBack: () => false, canGoForward: () => false, goBack() {}, goForward() {}, setZoomLevel() {},
    });
    class FakeView {
      constructor() { this.webContents = makeWc(); this._bounds = null; instances.push(this); }
      setBackgroundColor() {}
      setBounds(b) { this._bounds = b; }
      getBounds() { return this._bounds; }
      setVisible() {}
    }
    const bviews = new Map(), bviewOwner = new WeakMap(), bviewState = new Map();
    const added = [], removed = [];
    loadSlice('function createBrowserView', '// ── App lifecycle ──', {
      require: () => ({ watchPage() {} }),
      ipcMain: { on: (n, f) => { handlers[n] = f; }, handle: (n, f) => { handlers[n] = f; } },
      WebContentsView: FakeView, bviews, bviewOwner, bviewState,
      mainWindow: { contentView: { addChildView: v => added.push(v), removeChildView: v => removed.push(v) }, webContents: { isDestroyed: () => false, send: () => {} } },
      shell: { openExternal: async () => {} },
      setTimeout, clearTimeout, setInterval, clearInterval, console,
    });
    const on = handlers['browser:create'];
    assert.equal(typeof on, 'function', 'browser:create handler missing (slice)');
    on(null, 'v1', 'https://example.com/start');
    handlers['browser:resize'](null, 'v1', { x: 10, y: 20, width: 800, height: 600 });
    handlers['browser:show'](null, 'v1');
    const view1 = bviews.get('v1');
    assert.ok(view1, 'view not created');
    await handlers['browser:reload'](null, 'v1');
    assert.equal(view1.webContents.reloaded, true, 'healthy reload did not reload in place');
    assert.equal(instances.length, 1, 'healthy reload recreated the view unnecessarily');
    view1.webContents._busy = true;
    await handlers['browser:reload'](null, 'v1');
    assert.equal(view1.webContents.closed, true, 'wedged guest was not closed');
    assert.equal(instances.length, 2, 'wedged guest was not recreated');
    const view2 = bviews.get('v1');
    assert.ok(view2 && view2 !== view1, 'recreated view not registered');
    assert.deepEqual({ ...view2._bounds }, { x: 10, y: 20, width: 800, height: 600 });
    assert.equal(view2.webContents._url, 'https://example.com/start');
    assert.ok(added.includes(view2), 'recreated visible view was not re-added');
    assert.equal(await view2.webContents.executeJavaScript('1'), 1, 'recreated guest not responsive');
    console.log(' - main native view: healthy reload in place, wedged guest recreated (url/bounds/visible preserved)');
  }
}

// ---------- A. real guest + real app.js handler ----------
const hostile = '<title>Hostile</title><script>var h=123;var p="not-a-function";var l={x:1};window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));</script>'
  + '<button id="go">Go</button><input aria-label="Search"><script>window.n=0;document.getElementById("go").onclick=()=>window.n++;</script>';
const cspPage = '<meta http-equiv="Content-Security-Policy" content="script-src \'unsafe-inline\'"><title>CSPPage</title>'
  + '<button id="go2">Go2</button><script>window.n2=0;document.getElementById("go2").onclick=()=>window.n2++;window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));</script>';
const svgPage = '<title>SVGPage</title><svg width="200" height="100"><rect x="10" y="10" width="80" height="40" fill="red"/><circle cx="150" cy="50" r="30"/><text x="10" y="90">svgtext</text></svg>'
  + '<math><mi>x</mi><mo>+</mo><mn>1</mn></math><template><button>TemplateBtn</button></template>'
  + '<div id="closed"></div><select aria-label="Many"><option value="1">One</option><option value="2">Two</option><option value="3">Three</option></select>'
  + '<script>const sr=document.getElementById("closed").attachShadow({mode:"closed"});sr.innerHTML="<button>HiddenShadow</button>";window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));</script>';
const uploadPage = '<title>UploadPage</title><input type="file" id="up"><div id="dz" style="width:120px;height:30px">Drop</div>'
  + '<script>window.info="";window.dropInfo="";document.getElementById("up").addEventListener("change",async e=>{const f=e.target.files[0];const buf=new Uint8Array(await f.arrayBuffer());window.info=f.name+":"+buf.length+":"+buf[0]+":"+buf[255]+":"+buf.reduce((a,b)=>a+b,0);});'
  + 'const dz=document.getElementById("dz");dz.addEventListener("dragover",e=>e.preventDefault());dz.addEventListener("drop",e=>{e.preventDefault();window.dropInfo=[...e.dataTransfer.files].map(f=>f.name+":"+f.size).join(",");});</script>';
const pageA = '<title>PageA</title><button id="a">InA</button><script>window.n=0;document.getElementById("a").onclick=()=>window.n++;</script>';
const pageB = '<title>PageB</title><button id="b">InB</button><script>window.n=0;document.getElementById("b").onclick=()=>window.n++;</script>';
const dlgPage = '<title>Dlg</title><script>window.__ready=1;addEventListener("beforeunload",e=>{e.preventDefault();e.returnValue="x";});</script><p>dialogs</p>';
const allBytesB64 = Buffer.from(Array.from({ length: 256 }, (_, i) => i)).toString('base64');

app.whenReady().then(async () => {
  await mainHandlerTests();
  win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const start = source.indexOf('  function createAgentTerminal');
  const handler = source.slice(start, source.indexOf("\n  systemColorScheme.addEventListener('change'", start));
  assert.ok(handler.length > 1000, 'handler slice missing');
  const scenario = `(async () => {
    const check = (v, m) => { if (!v) throw new Error(m); };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const phases = [];
    const snapshotBrowserPage = ${snapshot.toString()};
    const actOnBrowserPage = ${actOnBrowserPage.toString()};
    const browserEvalProgram = ${browserEvalProgram.toString()};
    const browserWaitUntilProgram = ${actMod.browserWaitUntilProgram.toString()};
    const surface = document.createElement('webview');
    surface.className = 'browser-surface';
    surface.style.cssText = 'display:flex;width:1000px;height:620px';
    document.body.append(surface);
    // Panel contract stub (mirrors the real factory): _recreateWebview replaces the element with a
    // fresh guest at the same URL — the busy-guest recovery path under test in section 7.
    let currentWv = surface, currentUrl = '';
    const panelPage = { _webReady: true, hidden: false,
      querySelector: sel => sel.includes('webview') ? currentWv : sel.includes('cfp-web-url') ? { value: '' } : sel.includes('cfp-web-body') ? document.body : null,
      _recreateWebview: async () => {
        const old = currentWv;
        const fresh = document.createElement('webview');
        fresh.className = 'browser-surface';
        fresh.style.cssText = old.style.cssText;
        fresh.src = currentUrl || 'about:blank';
        panelPage._webReady = false;
        old.replaceWith(fresh);
        currentWv = fresh;
        fresh.addEventListener('dom-ready', () => { panelPage._webReady = true; }, { once: true });
        return fresh;
      } };
    const chatEntry = { id:'chat', type:'terminal', threadHistory:true, _panelPage:panelPage };
    const entry = { id:'browser', type:'browser', url:'https://example.com/', browserContainer:document.body,
      _animateAgentCursor: async () => true, _agentCursorPulse: () => {}, _hideAgentCursor: () => {},
      _agentAnnotate: () => true, _clearAgentAnnotations: () => {}, _followAgentTarget: () => {}, _setAgentBusy: () => {}, _setAgentCursorPressed: () => {} };
    const workspace = {id:'workspace', terminals:[entry, chatEntry]}, workspaces = [workspace];
    const findTermById = id => id === entry.id ? {term:entry, ws:workspace} : id === chatEntry.id ? {term:chatEntry, ws:workspace} : null;
    const getWorkspaceTerminals = ws => ws.terminals;
    const activateWorkspace = () => {}; const activateTerminal = () => {}; const activateChatPanelTab = () => {};
    const chatPanelWebPage = t => t._panelPage || null; const chatPanelWebUrl = t => t._panelPage ? (currentUrl || null) : null; const openChatBrowserPanel = () => null;
    const serializeLayout = () => null; const findGroupContainingTerm = () => null;
    const activeWsId = 'workspace'; const findWs = id => workspaces.find(w => w.id === id); const SPLIT_MIN_PX = 200; const saveState = () => {};
    const uuid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
    ${handler}
    const guest = code => currentWv.executeJavaScript(code);
    const read = o => handleAgentRequest({method:'read', params:{paneId:entry.id, ...(o||{})}});
    const act = async p => { const r = await handleAgentRequest({method:'act', params:{paneId:entry.id, ...p}}); await _agentSettling.get(entry.id); return r; }; // the checks read the page directly, not through a request that waits for the input
    const ev = p => handleAgentRequest({method:'evaluate', params:{paneId:entry.id, ...p}});
    const load = async (surf, html) => {
      const ready = new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('load timeout')), 15000); surf.addEventListener('dom-ready', () => { clearTimeout(t); res(); }, { once: true }); });
      const target = surf === surface ? currentWv : surf;
      if (target === currentWv) currentUrl = 'data:text/html,' + encodeURIComponent(html);
      target.src = 'data:text/html,' + encodeURIComponent(html);
      await ready; await sleep(300);
    };
    const errsEmpty = async label => { const e = await guest('JSON.stringify(window.__errs || [])').catch(() => 'ERR'); check(e === '[]', label + ' raised page errors: ' + e); };
    try {

    // 1) Hostile colliding globals (window.h / p / l as Draw.io bundles leave them).
    await load(surface, ${JSON.stringify(hostile)});
    let snap = await read({ maxChars: 1000 });
    check(snap.accessible && snap.title === 'Hostile', 'hostile-globals read failed: ' + JSON.stringify(snap).slice(0, 300));
    const clicked = await act({ action:'click', target:{ text:'Go' } });
    check(clicked.acted && (await guest('window.n')) === 1, 'hostile-globals act failed: ' + JSON.stringify(clicked));
    const hg = await ev({ expression:'h + "|" + typeof p + "|" + typeof l' });
    check(hg.value === '123|string|object', 'hostile globals disturbed: ' + JSON.stringify(hg));
    await errsEmpty('hostile globals');
    phases.push('colliding window.h/p/l globals: read/act/evaluate unaffected');

    // 2) No-unsafe-eval CSP: injected programs (CDP) still run; page inline script works.
    await load(surface, ${JSON.stringify(cspPage)});
    snap = await read({ maxChars: 800 });
    check(snap.accessible && snap.title === 'CSPPage', 'CSP read failed: ' + JSON.stringify(snap).slice(0, 300));
    check((await ev({ expression:'document.title' })).value === 'CSPPage', 'CSP evaluate title failed');
    check((await ev({ expression:'(()=>{window.__ev=7;return 7})()' })).value === 7, 'CSP evaluate program failed');
    check((await act({ action:'click', target:{ selector:'#go2' } })).acted && (await guest('window.n2')) === 1, 'CSP act failed');
    // waitFor until + turbo fast click under no-'unsafe-eval' CSP: the injected
    // program is interpolated once (no page eval), polled in-guest.
    const cspUntil = await act({ action:'waitFor', until:'window.n2 === 1 && "csp-ready"', timeoutMs:2000 });
    check(cspUntil.acted && cspUntil.value === 'csp-ready', 'CSP waitFor until failed: ' + JSON.stringify(cspUntil));
    const cspUntilTimeout = await act({ action:'waitFor', until:'false', timeoutMs:200, optional:true });
    check(!cspUntilTimeout.acted && cspUntilTimeout.skipped === true, 'CSP until timeout/optional wrong: ' + JSON.stringify(cspUntilTimeout));
    const cspFast = await act({ action:'click', target:{ selector:'#go2' }, fast:true });
    check(cspFast.acted && (await guest('window.n2')) === 2, 'CSP turbo click failed: ' + JSON.stringify(cspFast));
    let nestedEval = 'value';
    try { const r = await ev({ expression:'eval("1+1")' }); check(r.value === 2, 'nested eval value wrong'); }
    catch (e) { nestedEval = /EvalError|Content Security|unsafe-eval|eval/i.test(String(e.message || e)) ? 'page-CSP-blocked (recorded)' : 'OTHER: ' + e.message; check(nestedEval.startsWith('page-CSP'), 'nested eval failed unexpectedly: ' + e.message); }
    phases.push('no-unsafe-eval CSP: read/evaluate/act ok (direct eval() in page: ' + nestedEval + ')');
    await errsEmpty('CSP page');

    // 3) SVG / MathML / template / closed-shadow snapshot robustness.
    await load(surface, ${JSON.stringify(svgPage)});
    snap = await read({ maxChars: 2000 });
    check(snap.accessible && snap.title === 'SVGPage', 'SVG read failed: ' + JSON.stringify(snap).slice(0, 300));
    check(!snap.text.includes('HiddenShadow'), 'closed shadow DOM leaked into snapshot');
    check(snap.controls.find(c => c.label === 'Many')?.options?.length === 3, 'SVG page select options missing');
    phases.push('SVG/MathML/template/closed-shadow snapshot ok, no leaks');
    await errsEmpty('SVG page');

    // 4) Evaluate serializer edges (direct program execution in guest).
    const prog = ${JSON.stringify(browserEvalProgram.toString())};
    const build = new Function('return (' + prog + ')')();
    const runEv = async (expr, awaitP) => guest(build(expr, awaitP !== false));
    let r = await runEv('(()=>{const o={a:1};o.self=o;return o})()');
    check(r.__tvOk && r.value.a === 1 && r.value.self === '[circular]', 'circular serialize failed: ' + JSON.stringify(r.value));
    r = await runEv('(()=>{let o={v:0};for(let i=0;i<8;i++)o={v:i,next:o};return o})()');
    check(r.__tvOk && JSON.stringify(r.value).includes('[max-depth]'), 'deep serialize failed');
    r = await runEv('Array.from({length:100},(_,i)=>i)');
    check(r.__tvOk && r.value.length === 100 && r.value[99] === 99, 'list cut short: len=' + (r.value && r.value.length));
    r = await runEv('Array.from({length:3000},(_,i)=>i)');
    check(r.__tvOk && r.value.length === 2001 && r.value[2000] === '…[+1000 more]', 'a capped list must say so: ' + JSON.stringify(r.value?.slice?.(-1)));
    r = await runEv('10n'); check(r.__tvOk && r.value === '10' && r.valueType === 'bigint', 'bigint serialize failed: ' + JSON.stringify(r));
    r = await runEv('undefined'); check(r.__tvOk && r.value === null && r.valueType === 'undefined', 'undefined serialize failed');
    r = await runEv('[NaN, Infinity, -Infinity]'); check(r.__tvOk && r.value[0] === 'NaN' && r.value[1] === 'Infinity', 'non-finite serialize failed: ' + JSON.stringify(r.value));
    r = await runEv('function namedFn(){}'); check(r.__tvOk && r.value === null && r.valueType === 'undefined', 'function definition should be invoked once: ' + JSON.stringify(r));
    r = await runEv('(()=>{window.__iife=7;return 7})()'); check(r.__tvOk && r.value === 7, 'already-invoked IIFE double-invoked: ' + JSON.stringify(r));
    r = await runEv('new Date(0)'); check(r.__tvOk && r.value.__date === '1970-01-01T00:00:00.000Z', 'date serialize failed');
    r = await runEv('new Promise(res=>setTimeout(()=>res("late"),30))', false);
    check(r.__tvOk && r.pending === true && r.value === null, 'pending serialize failed: ' + JSON.stringify(r));
    r = await runEv('async () => "arrow-async"'); check(r.__tvOk && r.value === 'arrow-async', 'async arrow failed');
    phases.push('evaluate serializer edges ok (circular/deep/array-cap/bigint/undefined/non-finite/function/date/pending)');

    // 5) Binary upload round-trip + multi-file drop.
    await load(surface, ${JSON.stringify(uploadPage)});
    const up = await act({ action:'upload', target:{ selector:'#up' }, files:[{ name:'bin.dat', dataBase64:${JSON.stringify(allBytesB64)} }] });
    check(up.acted && up.mode === 'input', 'binary upload did not act: ' + JSON.stringify(up));
    let infoNow = '';
    for (let i = 0; i < 30 && !infoNow; i++) { infoNow = await guest('window.info'); if (!infoNow) await sleep(100); }
    check(infoNow === 'bin.dat:256:0:255:32640', 'binary round-trip mismatch: up=' + JSON.stringify(up) + ' info=' + JSON.stringify(infoNow));
    const drop = await act({ action:'upload', target:{ selector:'#dz' }, files:[{ name:'a.txt', text:'hi' }, { name:'b.txt', text:'hey' }] });
    check(drop.acted && drop.mode === 'drop' && (await guest('window.dropInfo')) === 'a.txt:2,b.txt:3', 'multi-file drop failed: ' + JSON.stringify(drop));
    phases.push('binary upload round-trip (256 bytes, checksum) + multi-file drop ok');

    // 6) Navigation cache invalidation: read/act keep working on the new document.
    await load(surface, ${JSON.stringify(pageA)});
    snap = await read({ maxChars: 500 });
    check(snap.accessible && snap.title === 'PageA', 'pageA read failed');
    check((await act({ action:'click', target:{ selector:'#a' } })).acted && (await guest('window.n')) === 1, 'pageA act failed');
    await load(surface, ${JSON.stringify(pageB)});
    snap = await read({ maxChars: 500 });
    check(snap.accessible && snap.title === 'PageB', 'post-navigation read failed (stale guest cache?): ' + JSON.stringify(snap).slice(0, 300));
    check((await act({ action:'click', target:{ selector:'#b' } })).acted && (await guest('window.n')) === 1, 'post-navigation act failed');
    phases.push('navigation invalidates cached guest fns (read+act on new document ok)');

    // 7) Busy-loop guest: evaluate times out actionably; agent reload detects the wedge (ping
    //    timeout) and recovers by recreating the guest element (reload()/loadURL() queue behind
    //    the spinning main thread and never run — verified separately).
    const evChat = p => handleAgentRequest({method:'evaluate', params:{paneId:chatEntry.id, ...p}});
    const t0 = Date.now();
    let busyMsg = '';
    try { await evChat({ expression:'new Promise(()=>{while(true){}})', timeoutMs:2000 }); } catch (e) { busyMsg = String(e.message || e); }
    check(/timed out after 2000ms/.test(busyMsg), 'busy evaluate did not time out actionably: ' + busyMsg);
    check(Date.now() - t0 < 12000, 'busy evaluate timeout took too long');
    phases.push('busy-loop evaluate bounded at 2s timeout: ' + busyMsg.slice(0, 80));
    const reloaded = await handleAgentRequest({method:'act', params:{paneId:chatEntry.id, action:'reload', timeoutMs:10000}});
    check(reloaded.acted, 'panel reload (recreate) during/after busy loop failed: ' + JSON.stringify(reloaded));
    await sleep(500);
    snap = await handleAgentRequest({method:'read', params:{paneId:chatEntry.id, maxChars:500}});
    check(snap.accessible && snap.title === 'PageB', 'post-busy recovery read failed: ' + JSON.stringify(snap).slice(0, 300));
    check((await guest('window.n')) === 0, 'recreated guest is not a fresh document');
    phases.push('busy guest recovered via element recreation on reload (fresh document, read ok)');

    // 8) disableDialogs surface: alert() returns immediately; beforeunload nav outcome recorded.
    const surf2 = document.createElement('webview');
    surf2.className = 'browser-surface';
    surf2.style.cssText = 'display:flex;width:500px;height:300px';
    surf2.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes, disableDialogs=yes');
    document.body.append(surf2);
    await load(surf2, ${JSON.stringify(dlgPage)});
    const guest2 = code => surf2.executeJavaScript(code);
    const alertRes = await Promise.race([
      guest2("window.__ar = String(alert('hi')); window.__after = 1; 'done'"),
      sleep(6000).then(() => 'TIMEOUT'),
    ]);
    check(alertRes === 'done' && (await guest2('window.__after')) === 1, 'alert() blocked a disableDialogs guest: ' + alertRes);
    let navOutcome = 'proceeded';
    try {
      await Promise.race([
        (async () => { const ready = new Promise(res => surf2.addEventListener('dom-ready', res, { once: true })); surf2.src = 'data:text/html,' + encodeURIComponent('<title>Dlg2</title>'); await ready; })(),
        sleep(6000).then(() => { throw new Error('nav-timeout'); }),
      ]);
    } catch (e) { navOutcome = 'BLOCKED (' + e.message + ')'; }
    phases.push('disableDialogs: alert() suppressed (returned immediately); beforeunload navigation: ' + navOutcome);

    // 9) Realtime latency budgets: cached-path actions should feel near-instant (navigation to a
    //    local document is the baseline). Measure each hop and report the within-1s share.
    const latency = [];
    const timed = async (label, fn) => { const s = Date.now(); const r = await fn(); latency.push({ label, ms: Date.now() - s }); return r; };
    await timed('read-cached', () => read({ maxChars: 500 }));
    await timed('evaluate', () => ev({ expression: '1+1' }));
    await timed('click-selector', () => act({ action:'click', target:{ selector:'#b' } }));
    await timed('navigate-domready', () => load(currentWv, ${JSON.stringify(pageA)}));
    await timed('read-after-nav', () => read({ maxChars: 500 }));
    const budgets = { 'read-cached': 2000, evaluate: 2000, 'click-selector': 3000, 'navigate-domready': 8000, 'read-after-nav': 2000 };
    for (const l of latency) check(l.ms < budgets[l.label], 'latency budget missed: ' + l.label + ' took ' + l.ms + 'ms (budget ' + budgets[l.label] + 'ms)');
    const realtimeShare = latency.filter(l => l.ms < 1000).length + '/' + latency.length;
    phases.push('latency: ' + latency.map(l => l.label + '=' + l.ms + 'ms').join(' ') + ' | within-1s share ' + realtimeShare);
    } catch (e) {
      return { phases, wcId: currentWv.getWebContentsId(), error: String(e && e.stack || e) };
    }
    return { phases, wcId: currentWv.getWebContentsId() };
  })()`;
  let result;
  try {
    result = await win.webContents.executeJavaScript(scenario);
  } catch (error) {
    console.error('hard scenario failed:', error.message);
    throw error;
  }
  if (result.error) {
    for (const p of result.phases) console.log(' - ' + p);
    throw new Error('hard scenario failed: ' + result.error);
  }
  for (const p of result.phases) console.log(' - ' + p);
  // beforeunload A/B on the live guest: arm a guard (Draw.io-style), give the page trusted
  // activation, then navigate — without the allowance the prompt auto-cancels and the load
  // aborts; with main's will-prevent-unload allowance (attached here, product registers it
  // in web-contents-created) the embedder navigation proceeds.
  {
    const wc = webContents.fromId(result.wcId);
    await wc.executeJavaScript("addEventListener('beforeunload',e=>{e.preventDefault();e.returnValue='x'}); window.onbeforeunload=()=>'x'; 1");
    wc.sendInputEvent({ type: 'mouseDown', x: 100, y: 100 });
    wc.sendInputEvent({ type: 'mouseUp', x: 100, y: 100 });
    await sleep(250);
    const tryNav = async () => {
      const done = new Promise(res => wc.once('did-finish-load', () => res('loaded')));
      const loadP = wc.loadURL('data:text/html,<title>UnloadOK</title><p>ok</p>').then(() => 'resolved').catch(e => 'rejected:' + String(e.message || e).slice(0, 60));
      const raced = await Promise.race([done, loadP, sleep(7000).then(() => 'timeout')]);
      let title = null;
      try { title = await Promise.race([wc.executeJavaScript('document.title'), sleep(3000).then(() => 'unresponsive')]); } catch { title = 'exec-error'; }
      return { raced, title };
    };
    const before = await tryNav();
    console.log(' - beforeunload without allowance:', JSON.stringify(before));
    wc.on('will-prevent-unload', e => { e.preventDefault(); });
    const after = await tryNav();
    console.log(' - beforeunload with allowance:', JSON.stringify(after));
    assert.equal(after.title, 'UnloadOK', 'navigation after will-prevent-unload allowance did not proceed: ' + JSON.stringify(after));
  }
  const guestWc = webContents.fromId(result.wcId);
  const img = await Promise.race([
    guestWc.capturePage(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('post-recovery screenshot timed out')), 12000)),
  ]);
  assert.ok(!img.isEmpty(), 'post-recovery screenshot empty');
  console.log('PASS: hard cases (hostile globals, CSP, serializer, binary upload, navigation, busy-loop recovery, dialogs, main capture/evaluate timeouts)');
  clearTimeout(timer); win.destroy(); app.quit();
}).catch(error => { console.error(error); win?.destroy(); app.exit(1); });
