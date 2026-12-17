// Run: node --expose-gc scripts/bench-memory.js threads   (main-process history caches)
//      node scripts/bench-memory.js                        (renderer scrollback heap, headless Electron)
// No installs; uses the repo's existing node_modules. All fixtures under os.tmpdir(), cleaned up.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const root = path.join(__dirname, '..');

async function threadsProbe() {
  const threads = require(path.join(root, 'electron', 'threads.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-mem-'));
  const N = 16, ITEMS = 300, OUT = 8000;
  let seededBytes = 0;
  try {
    for (let i = 0; i < N; i++) {
      const dir = path.join(tmp, 't' + i);
      fs.mkdirSync(dir, { recursive: true });
      const items = Array.from({ length: ITEMS }, (_, j) => ({ role: 'tool', ts: new Date(1700000000000 + j * 1000).toISOString(), text: 'call ' + j, output: 'x'.repeat(OUT) + ':' + i + ':' + j }));
      const segs = [{ harness: 'claude', since: 0, sessionId: 's' + i, items }];
      const hist = JSON.stringify({ segments: segs });
      fs.writeFileSync(path.join(dir, 'history.json'), hist);
      fs.writeFileSync(path.join(dir, 'thread.json'), JSON.stringify({ id: 't' + i, title: 'T' + i, segments: [{ harness: 'claude', since: 0, sessionId: 's' + i }] }));
      seededBytes += Buffer.byteLength(hist);
    }
    global.gc?.();
    const base = process.memoryUsage().heapUsed;
    for (let i = 0; i < N; i++) {
      const meta = { id: 't' + i, title: 'T' + i, segments: [{ harness: 'claude', sessionId: 's' + i, since: 0, frozen: true }] };
      await threads.threadHistory(meta, os.homedir(), tmp);
    }
    global.gc?.();
    const retained = (process.memoryUsage().heapUsed - base) / 1048576;
    console.log('threads probe: dirs=' + N + ' seeded=' + (seededBytes / 1048576).toFixed(1) + 'MB history.json, heap retained after caching all: ' + retained.toFixed(1) + 'MB');
    // Second round = steady-state cache hits; heap should not grow much.
    const base2 = process.memoryUsage().heapUsed;
    for (let i = 0; i < N; i++) {
      const meta = { id: 't' + i, title: 'T' + i, segments: [{ harness: 'claude', sessionId: 's' + i, since: 0, frozen: true }] };
      await threads.threadHistory(meta, os.homedir(), tmp);
    }
    global.gc?.();
    console.log('threads probe: second round growth: ' + ((process.memoryUsage().heapUsed - base2) / 1048576).toFixed(1) + 'MB');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv.includes('threads')) {
  threadsProbe().then(() => process.exit(0), e => { console.error(e); process.exit(1); });
} else if (!process.versions.electron) {
  const { spawnSync } = require('child_process');
  const r = spawnSync(require('electron'), [__filename, ...process.argv.slice(2), '--no-sandbox'], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } });
  process.exit(r.status ?? 1);
} else {
  const { app, BrowserWindow } = require('electron');
  app.commandLine.appendSwitch('use-gl', 'angle');
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
  app.commandLine.appendSwitch('enable-precise-memory-info');
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
  const timeout = setTimeout(() => { console.error('scrollback probe timed out'); app.exit(1); }, 180000);
  app.on('window-all-closed', e => e.preventDefault());
  app.whenReady().then(async () => {
    if (process.argv.includes('dom')) {
      const win = new BrowserWindow({ show: false, width: 1400, height: 900, webPreferences: { offscreen: true, backgroundThrottling: false } });
      await win.loadURL(require('url').pathToFileURL(path.join(root, 'dist', 'index.html')).href);
      await new Promise(r => setTimeout(r, 3000));
      const out = await win.webContents.executeJavaScript(`(async () => {
        const heap = () => Math.round(performance.memory.usedJSHeapSize / 104857.6) / 10;
        const gc2 = () => { if (window.gc) { gc(); gc(); } };
        gc2();
        const h0 = heap();
        const totalNodes = document.getElementsByTagName('*').length;
        const so = document.querySelector('#settings-overlay');
        const settingsNodes = so ? so.getElementsByTagName('*').length : 0;
        if (so) so.remove();
        gc2();
        const h1 = heap();
        const terms = []; const wrap = document.createElement('div'); wrap.style.display = 'none'; document.body.appendChild(wrap);
        for (let i = 0; i < 12; i++) { const t = new Terminal({ cols: 120, rows: 40, fontSize: 13, scrollback: 2000 }); const el = document.createElement('div'); wrap.appendChild(el); t.open(el); terms.push(t); }
        gc2();
        const h2 = heap();
        terms.forEach(t => t.dispose()); wrap.remove();
        gc2();
        const h3 = heap();
        const flow = document.createElement('div'); document.body.appendChild(flow);
        let html = '';
        for (let i = 0; i < 2000; i++) html += '<div class="thr-msg" data-key="m' + i + '"><div class="thr-msg-text">' + 'message text '.repeat(30) + i + '</div></div>';
        flow.innerHTML = html;
        gc2();
        const h4 = heap();
        flow.remove(); gc2();
        const h5 = heap();
        return { h0, h1, h2, h3, h4, h5, totalNodes, settingsNodes, hasGc: !!window.gc, procIcons: window.PROC_ICON_PATHS ? Object.keys(window.PROC_ICON_PATHS).length : 0 };
      })()`);
      console.log('dom probe: totalNodes=' + out.totalNodes + ' settingsNodes=' + out.settingsNodes + ' procIcons=' + out.procIcons + ' hasGc=' + out.hasGc);
      console.log('dom probe: heap loaded=' + out.h0 + 'MB, settings DOM=' + (out.h0 - out.h1).toFixed(1) + 'MB, 12 idle xterms=' + (out.h2 - out.h1).toFixed(1) + 'MB, chat DOM 2000 msgs=' + (out.h4 - out.h3).toFixed(1) + 'MB, after-remove residue=' + (out.h5 - out.h0).toFixed(1) + 'MB');
      clearTimeout(timeout);
      win.destroy();
      app.exit(0);
      return;
    }
    const xtermJs = fs.readFileSync(path.join(root, 'vendor/xterm/xterm.js'), 'utf8');
    const xtermCss = fs.readFileSync(path.join(root, 'vendor/xterm/xterm.css'), 'utf8');
    for (const cfg of [10000, 3000, 2000, 1000]) {
      const win = new BrowserWindow({ show: false, width: 1400, height: 900, webPreferences: { offscreen: true, backgroundThrottling: false } });
      await win.loadURL('about:blank');
      await win.webContents.insertCSS(xtermCss);
      await win.webContents.executeJavaScript(xtermJs);
      const out = await win.webContents.executeJavaScript(`(async () => {
        const base = performance.memory ? performance.memory.usedJSHeapSize : 0;
        const term = new Terminal({ cols: 160, rows: 50, fontSize: 13, scrollback: ${cfg}, allowTransparency: false });
        const el = document.createElement('div'); document.body.appendChild(el); term.open(el);
        const line = 'lorem ipsum dolor sit amet 1234567890 lorem ipsum dolor sit amet '.slice(0, 140) + '\\r\\n';
        const data = line.repeat(20000);
        await new Promise(res => term.write(data, res));
        await new Promise(res => setTimeout(res, 200));
        const heap = performance.memory ? performance.memory.usedJSHeapSize : 0;
        const lines = term.buffer.active.length;
        term.dispose();
        return { deltaMB: Math.round((heap - base) / 104857.6) / 10, lines };
      })()`);
      let procMb = -1;
      try {
        const pm = await win.webContents.getProcessMemoryInfo?.();
        if (pm?.workingSetSize) procMb = Math.round(pm.workingSetSize / 1024 * 10) / 10;
        else { const m = app.getAppMetrics().find(x => x.pid === win.webContents.getOSProcessId()); if (m) procMb = Math.round((m.memory.workingSetSize || 0) / 1024 * 10) / 10; }
      } catch {}
      console.log('scrollback=' + cfg + ': JS heap delta ' + out.deltaMB + 'MB, renderer working set ' + procMb + 'MB, buffer lines retained ' + out.lines);
      win.destroy();
      await new Promise(r => setTimeout(r, 400));
    }
    clearTimeout(timeout);
    app.exit(0);
  }).catch(e => { console.error(e); app.exit(1); });
}
