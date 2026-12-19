#!/usr/bin/env node
// Live mega-test: the original Draw.io failure, end to end through the real
// app.js handler with the SHIPPED (dist) guest functions.
//   - read (snapshot) on app.diagrams.net used to fail with
//     "Script failed to execute" / "h is not defined" (minified-file-scope helper
//     lost in serialization) and element-target act died with "p is not a function".
//   - Draw.io's error handler then alert()ed, blocking the guest thread so every
//     later read/screenshot timed out behind a native "terminalvibe" dialog.
// Asserts for both themes (classic ui=kennedy and the default/simple UI the narrow
// pane picks): read works twice (fresh + cached guest fn), act resolves real
// targets, evaluate returns values and surfaces guest throws with their stack
// (never the opaque helper ReferenceError), screenshots capture, and NO page
// error/alert is raised by any of it. Then loads a clock via the same #create
// URL flow as the original task and re-checks read/evaluate/screenshot.
// Needs network. Without it the test SKIPs (exit 0) unless TV_DRAWIO_TEST=1.
if (!process.versions.electron) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined };
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], { stdio: 'inherit', env });
  process.exit(result.status ?? 1);
}
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, webContents } = require('electron');
const snapshot = require('../dist/browser-snapshot');
const actMod = require('../dist/browser-act');
const actOnBrowserPage = actMod;
const { browserEvalProgram } = actMod;
const root = path.join(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let win;
const timer = setTimeout(() => { console.error('Draw.io test timed out'); app.exit(1); }, 240000);

const clockCell = (id, value, style, x, y, w, h) =>
  `<mxCell id="${id}" value="${value}" style="${style}" vertex="1" parent="1"><mxGeometry x="${x}" y="${y}" width="${w}" height="${h}" as="geometry"/></mxCell>`;
const clockXml = '<mxfile host="app.diagrams.net"><diagram id="clock" name="Clock"><mxGraphModel dx="900" dy="650" grid="0" page="1" pageScale="1" pageWidth="840" pageHeight="640"><root><mxCell id="0"/><mxCell id="1" parent="0"/>'
  + clockCell('rim', '', 'ellipse;fillColor=#22304A;strokeColor=#111111;strokeWidth=3;', 220, 120, 400, 400)
  + clockCell('face', '', 'ellipse;fillColor=#FFF9EE;strokeColor=#22304A;', 240, 140, 360, 360)
  + clockCell('n12', '12', 'fillColor=none;strokeColor=none;fontSize=28;fontStyle=1;fontColor=#22304A;align=center;verticalAlign=middle;', 390, 170, 60, 44)
  + clockCell('n3', '3', 'fillColor=none;strokeColor=none;fontSize=28;fontStyle=1;fontColor=#22304A;align=center;verticalAlign=middle;', 560, 298, 60, 44)
  + clockCell('n6', '6', 'fillColor=none;strokeColor=none;fontSize=28;fontStyle=1;fontColor=#22304A;align=center;verticalAlign=middle;', 390, 430, 60, 44)
  + clockCell('n9', '9', 'fillColor=none;strokeColor=none;fontSize=28;fontStyle=1;fontColor=#22304A;align=center;verticalAlign=middle;', 230, 298, 60, 44)
  + clockCell('hour', '', 'rounded=1;fillColor=#22304A;strokeColor=#22304A;rotation=-150;', 300, 250, 120, 12)
  + clockCell('minute', '', 'rounded=1;fillColor=#22304A;strokeColor=#22304A;rotation=-30;', 420, 280, 140, 8)
  + clockCell('pin', '', 'ellipse;fillColor=#D64541;strokeColor=#111111;', 409, 309, 22, 22)
  + '</root></mxGraphModel></diagram></mxfile>';
const clockUrl = 'https://app.diagrams.net/?ui=kennedy&dark=0&lang=en&grid=0#create='
  + encodeURIComponent(JSON.stringify({ type: 'xml', compressed: false, data: clockXml }));

app.whenReady().then(async () => {
  // Mirror electron/main.js: embedder navigations are not cancelled by a page's
  // beforeunload prompt (Draw.io arms one; without this the second theme load aborts).
  app.on('web-contents-created', (_e, wc) => { try { wc.on('will-prevent-unload', e => { e.preventDefault(); }); } catch {} });
  win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const start = source.indexOf('  function createAgentTerminal');
  const handler = source.slice(start, source.indexOf("\n  systemColorScheme.addEventListener('change'", start));
  assertHandler(handler);
  const scenario = `(async () => {
    const check = (v, m) => { if (!v) throw new Error(m); };
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const snapshotBrowserPage = ${snapshot.toString()};
    const actOnBrowserPage = ${actOnBrowserPage.toString()};
    const browserEvalProgram = ${browserEvalProgram.toString()};
    const surface = document.createElement('webview');
    surface.className = 'browser-surface';
    surface.style.cssText = 'display:flex;width:1100px;height:650px';
    document.body.append(surface);
    const entry = { id:'browser', type:'browser', url:'https://app.diagrams.net/', browserContainer:document.body,
      _animateAgentCursor: async () => true, _agentCursorPulse: () => {}, _hideAgentCursor: () => {},
      _agentAnnotate: () => true, _clearAgentAnnotations: () => {}, _followAgentTarget: () => {}, _setAgentBusy: () => {}, _setAgentCursorPressed: () => {} };
    const workspace = {id:'workspace', terminals:[entry]}, workspaces = [workspace];
    const findTermById = id => id === entry.id ? {term:entry, ws:workspace} : null;
    const getWorkspaceTerminals = ws => ws.terminals;
    const activateWorkspace = () => {}; const activateTerminal = () => {}; const activateChatPanelTab = () => {};
    const chatPanelWebPage = () => null; const chatPanelWebUrl = () => null; const openChatBrowserPanel = () => null;
    const serializeLayout = () => null; const findGroupContainingTerm = () => null;
    const activeWsId = 'workspace'; const findWs = id => workspaces.find(w => w.id === id); const SPLIT_MIN_PX = 200; const saveState = () => {};
    const uuid = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
    ${handler}
    const guest = code => surface.executeJavaScript(code);
    const load = async url => {
      const ready = new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('__NETWORK__ load timeout: ' + url)), 30000);
        surface.addEventListener('dom-ready', () => { clearTimeout(t); res(); }, { once: true });
      });
      const failed = new Promise(res => surface.addEventListener('did-fail-load', e => { if (e.isMainFrame !== false && e.errorCode !== -3) res(e); }));
      surface.src = url;
      await Promise.race([ready, failed.then(e => { throw new Error('__NETWORK__ did-fail-load ' + e.errorCode + ' ' + e.errorDescription); })]);
      await sleep(2500);
    };
    const phases = [];
    const checkClean = async label => {
      const alerts = await guest('JSON.stringify(window.__alerts || [])').catch(() => 'ERR');
      const errs = await guest('JSON.stringify(window.__errs || [])').catch(() => 'ERR');
      check(alerts === '[]', label + ': page alert() fired: ' + alerts);
      check(errs === '[]', label + ': page raised uncaught errors: ' + errs);
    };
    const installRecorders = async () => {
      await guest("window.__alerts=[];window.alert=m=>window.__alerts.push(String(m).slice(0,200));window.__errs=[];addEventListener('error',e=>window.__errs.push(String(e.message).slice(0,200)));1").catch(() => {});
    };
    for (const [label, url, clickFile] of [
      ['kennedy', 'https://app.diagrams.net/?ui=kennedy&dark=0&lang=en', true],
      ['simple', 'https://app.diagrams.net/?dark=0&lang=en', false],
    ]) {
      await load(url);
      await installRecorders();
      // The editor UI boots async after dom-ready (splash screen first): poll
      // until controls appear instead of trusting a fixed post-load sleep.
      let read1 = null;
      for (let i = 0; i < 40; i++) {
        read1 = await handleAgentRequest({method:'read', params:{paneId:entry.id, maxChars:2000}});
        if (read1.accessible && read1.controls.length > 5) break;
        await sleep(500);
      }
      check(read1.accessible && /draw\\.io|Diagram/i.test(read1.title || ''), label + ' read#1 failed: ' + JSON.stringify(read1).slice(0, 300));
      check(read1.controls.length > 5, label + ' read#1 has too few controls: ' + read1.controls.length);
      const read2 = await handleAgentRequest({method:'read', params:{paneId:entry.id, noText:true}});
      check(read2.accessible && read2.controls.length > 5, label + ' read#2 (cached guest fn) failed');
      phases.push(label + ' read x2 ok (controls=' + read1.controls.length + ', title=' + read1.title + ')');
      if (clickFile) {
        const clicked = await handleAgentRequest({method:'act', params:{paneId:entry.id, action:'click', target:{text:'File'}}});
        check(clicked.acted, label + ' act click File failed: ' + JSON.stringify(clicked));
        const menuText = await handleAgentRequest({method:'evaluate', params:{paneId:entry.id, expression:'document.body.innerText.includes("Open")'}});
        check(menuText.value === true, label + ' File menu did not open (no Open item)');
        await handleAgentRequest({method:'act', params:{paneId:entry.id, action:'press', key:'Escape'}});
        phases.push(label + ' act click File + menu ok');
      }
      const evTitle = await handleAgentRequest({method:'evaluate', params:{paneId:entry.id, expression:'document.title'}});
      check(/draw\\.io|Diagram/i.test(evTitle.value || ''), label + ' evaluate title failed: ' + JSON.stringify(evTitle));
      let throwMsg = '';
      try { await handleAgentRequest({method:'evaluate', params:{paneId:entry.id, expression:'(()=>{throw new Error("boom-drawio")})()'}}); }
      catch (e) { throwMsg = String(e.message || e); }
      check(/boom-drawio/.test(throwMsg), label + ' evaluate throw not surfaced: ' + throwMsg);
      check(!/ReferenceError: [hp] is not defined/.test(throwMsg) && !/Script failed to execute/.test(throwMsg), label + ' evaluate failed with the old helper error: ' + throwMsg);
      phases.push(label + ' evaluate ok');
      await checkClean(label);
      const shot = await guest('window.__tvShotReady = true; 1');
      check(shot === 1, label + ' guest unresponsive before screenshot');
      phases.push(label + ' clean (no alerts/page errors)');
    }
    // Clock via the original task's #create flow.
    await load(${JSON.stringify(clockUrl)});
    await installRecorders();
    const clockRead = await handleAgentRequest({method:'read', params:{paneId:entry.id, maxChars:3000}});
    check(clockRead.accessible, 'clock read failed: ' + JSON.stringify(clockRead).slice(0, 300));
    check(/12/.test(clockRead.text || ''), 'clock dial numbers missing from snapshot text');
    const svgCount = await handleAgentRequest({method:'evaluate', params:{paneId:entry.id, expression:'document.querySelectorAll(".geDiagramContainer svg").length'}});
    check(svgCount.value >= 1, 'clock shapes not rendered (no diagram svg): ' + JSON.stringify(svgCount));
    const up = await handleAgentRequest({method:'act', params:{paneId:entry.id, action:'upload', target:{selector:'.geDiagramContainer'}, files:[{name:'drop.drawio', type:'text/xml', text:'<mxfile/>'}]}});
    check(up.acted && up.mode === 'drop', 'clock upload-drop did not act: ' + JSON.stringify(up));
    phases.push('clock #create read+evaluate+upload-drop ok');
    await checkClean('clock');
    return { phases, wcId: surface.getWebContentsId() };
  })()`;
  let result;
  try {
    result = await win.webContents.executeJavaScript(scenario);
  } catch (error) {
    if (/__NETWORK__/.test(error.message || '') && !process.env.TV_DRAWIO_TEST) {
      console.log('SKIP: could not load app.diagrams.net (network): ' + error.message);
      clearTimeout(timer); win.destroy(); app.quit(); return;
    }
    throw error;
  }
  for (const p of result.phases) console.log(' - ' + p);
  const guestWc = webContents.fromId(result.wcId);
  const img = await Promise.race([
    guestWc.capturePage(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('drawio screenshot timed out (guest blocked?)')), 15000)),
  ]);
  if (img.isEmpty()) throw new Error('drawio screenshot empty');
  console.log('PASS: live Draw.io (kennedy + simple + clock #create) read/act/evaluate/upload/screenshot, no page errors or alerts');
  clearTimeout(timer); win.destroy(); app.quit();
}).catch(error => { console.error(error); win?.destroy(); app.exit(1); });

function assertHandler(handler) {
  if (!handler || handler.length < 1000) throw new Error('app.js handler slice not found');
}
