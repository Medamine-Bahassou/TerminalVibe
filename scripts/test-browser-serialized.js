#!/usr/bin/env node
// Regression test for the shipped-app browser_read/browser_act failure:
// "Uncaught ReferenceError: h is not defined" / "p is not a function" in guests
// (Draw.io popped its error dialog and alert()ed, blocking the guest thread).
// Root cause: esbuild-minified dist/browser-snapshot.js + dist/browser-act.js carry
// file-scope keepNames helpers; app.js serializes those functions into guests via
// Function.toString(), where the helper no longer exists. The fix ships those two
// files verbatim in dist (see scripts/build-dist.js). This test runs the DIST
// functions — never the repo sources — through the same serialized wrappers
// app.js/main.js use, in a real Electron webview guest, and asserts no page error
// is raised (window.__errs stays empty: a thrown guest script is what triggered
// Draw.io's dialog/alert cascade).
if (!process.versions.electron) {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined };
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], { stdio: 'inherit', env });
  process.exit(result.status ?? 1);
}
const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { app, BrowserWindow, webContents } = require('electron');
const root = path.join(__dirname, '..');
// Shipped-artifact guardrail: the serialized files must be byte-identical to source.
for (const f of ['browser-snapshot.js', 'browser-act.js']) {
  const src = fs.readFileSync(path.join(root, f), 'utf8');
  const dist = fs.readFileSync(path.join(root, 'dist', f), 'utf8');
  assert.equal(dist, src, `dist/${f} differs from ${f} — serialized guest functions must ship unminified: run node scripts/build-dist.js`);
  assert.ok(!/^var \w+=Object\.defineProperty/m.test(dist), `dist/${f} contains a file-scope minifier helper`);
}
const snapshot = require('../dist/browser-snapshot');
const actMod = require('../dist/browser-act');
const actOnBrowserPage = actMod;
assert.equal(typeof snapshot, 'function');
assert.equal(typeof actOnBrowserPage, 'function');
assert.equal(typeof actMod.pickPageElement, 'function');
assert.equal(typeof actMod.browserEvalProgram, 'function');
assert.equal(typeof actMod.browserWaitUntilProgram, 'function');
let win;
const timer = setTimeout(() => { console.error('Browser serialized test timed out'); app.exit(1); }, 90000);
const errOf = 'e=>({__tvError:String(e&&e.stack||e).slice(0,4000)})';
app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const fixture = '<title>Serialized</title><button id="go">Go</button><input aria-label="Search" value="">'
    + '<input type="file" id="up"><div id="dz" style="width:80px;height:24px">Drop</div>'
    + '<script>window.n=0;window.__errs=[];addEventListener("error",e=>window.__errs.push(String(e.message)));'
    + 'document.getElementById("go").onclick=()=>window.n++;'
    + 'document.getElementById("up").addEventListener("change",e=>{window.upInfo=e.target.files[0].name+":"+e.target.files[0].size;});'
    + 'const dz=document.getElementById("dz");dz.addEventListener("dragover",e=>e.preventDefault());'
    + 'dz.addEventListener("drop",e=>{e.preventDefault();window.dropInfo=e.dataTransfer.files[0].name+":"+e.dataTransfer.files[0].size;});</script>';
  const result = await win.webContents.executeJavaScript(`(async () => {
    const check = (v, m) => { if (!v) throw new Error(m); };
    const surface = document.createElement('webview');
    surface.style.cssText = 'display:flex;width:800px;height:500px';
    surface.src = 'data:text/html,' + encodeURIComponent(${JSON.stringify(fixture)});
    document.body.append(surface);
    await new Promise(r => surface.addEventListener('dom-ready', r, { once: true }));
    const guest = code => surface.executeJavaScript(code);
    const noErrs = async label => { const errs = await guest('window.__errs.join("|")'); check(!errs, label + ' raised a page error: ' + errs); };
    const snapSrc = ${JSON.stringify(snapshot.toString())};
    const actSrc = ${JSON.stringify(actOnBrowserPage.toString())};
    // 1) Snapshot via the dist function, app.js first-call wrapper shape.
    let snap = await guest('(p=>{try{const f=(' + snapSrc + ');window.__tvSnap2=f;return Promise.resolve().then(()=>f(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({maxChars:1000})');
    check(snap && !snap.__tvError && snap.title === 'Serialized' && snap.controls.some(c => c.label === 'Search'), 'dist snapshot failed: ' + JSON.stringify(snap).slice(0, 400));
    await noErrs('dist snapshot');
    // 2) Snapshot via cached-second wrapper.
    snap = await guest('(p=>{try{const r=window.__tvSnap2;if(!r)return{__tvInit:1};return Promise.resolve().then(()=>r(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({maxChars:1000})');
    check(snap && !snap.__tvError && snap.title === 'Serialized', 'dist snapshot (cached) failed: ' + JSON.stringify(snap).slice(0, 300));
    // 3) Act click by text via dist function (first-call + cached wrappers).
    let r = await guest('(p=>{try{const f=(' + actSrc + ');window.__tvAct2=f;return Promise.resolve().then(()=>f(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({action:"click",phase:"run",target:{text:"Go"}})');
    check(r && r.acted && !r.__tvError && (await guest('window.n')) === 1, 'dist act click failed: ' + JSON.stringify(r));
    r = await guest('(p=>{try{const r=window.__tvAct2;if(!r)return{__tvInit:1};return Promise.resolve().then(()=>r(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({action:"click",phase:"run",target:{selector:"#go"}})');
    check(r && r.acted && (await guest('window.n')) === 2, 'dist act click (cached) failed: ' + JSON.stringify(r));
    await noErrs('dist act');
    // 4) pickPageElement (dist) resolves a synthetic hover+click with a selector.
    const picked = await guest('(async()=>{ const pick = (' + ${JSON.stringify(actMod.pickPageElement.toString())} + '); const pending = pick("#f0f"); const el = document.getElementById("go"); el.dispatchEvent(new MouseEvent("mousemove",{bubbles:true})); el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true})); return await Promise.race([pending, new Promise(res=>setTimeout(()=>res(null),3000))]); })()');
    check(picked && picked.selector === '#go' && picked.rect.width > 0, 'dist pickPageElement failed: ' + JSON.stringify(picked));
    await noErrs('dist pick');
    // 5) browser_evaluate program (dist builder): value, and a guest throw returns __tvError
    //    as a VALUE with no page-level uncaught error (no Draw.io-style dialog cascade).
    const prog = ${JSON.stringify(actMod.browserEvalProgram.toString())};
    const build = new Function('return (' + prog + ')')();
    let ev = await guest(build('document.title', true));
    check(ev && ev.__tvOk && ev.value === 'Serialized', 'dist evaluate failed: ' + JSON.stringify(ev));
    ev = await guest(build('(()=>{throw new Error("boom-serialized")})()', true));
    check(ev && typeof ev.__tvError === 'string' && /boom-serialized/.test(ev.__tvError), 'dist evaluate throw not captured: ' + JSON.stringify(ev));
    await noErrs('dist evaluate');
    // 5b) browserWaitUntilProgram (dist builder): truthy value, delayed poll,
    //     function form, deadline-bounded never-settling promise, timeout shape.
    const waitProgSrc = ${JSON.stringify(actMod.browserWaitUntilProgram.toString())};
    const buildWait = new Function('return (' + waitProgSrc + ')')();
    let wu = await guest(buildWait('document.title', 1000));
    check(wu && wu.__tvOk && wu.found && wu.value === 'Serialized', 'dist waitUntil immediate failed: ' + JSON.stringify(wu));
    wu = await guest(buildWait('window.n === 2 && "two"', 1000));
    check(wu && wu.found && wu.value === 'two', 'dist waitUntil value failed: ' + JSON.stringify(wu));
    const wuT0 = Date.now();
    wu = await guest(buildWait('new Promise(() => {})', 250));
    check(wu && wu.__tvOk && wu.timedOut === true && Date.now() - wuT0 < 3000, 'dist waitUntil deadline failed: ' + JSON.stringify(wu) + ' after ' + (Date.now() - wuT0) + 'ms');
    wu = await guest(buildWait('() => "fn-form"', 1000));
    check(wu && wu.found && wu.value === 'fn-form', 'dist waitUntil function form failed: ' + JSON.stringify(wu));
    await noErrs('dist waitUntil');
    // 5c) Turbo fast act via dist function: discrete click still lands.
    r = await guest('(p=>{try{const f=window.__tvAct2;return Promise.resolve().then(()=>f(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({action:"click",phase:"run",target:{selector:"#go"},fast:true})');
    check(r && r.acted && !r.__tvError && (await guest('window.n')) === 3, 'dist turbo click failed: ' + JSON.stringify(r));
    await noErrs('dist turbo act');
    // 6) upload via dist act: file input + dropzone.
    r = await guest('(p=>{try{const f=window.__tvAct2;return Promise.resolve().then(()=>f(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({action:"upload",phase:"run",target:{selector:"#up"},files:[{name:"a.txt",type:"text/plain",text:"héllo"}]})');
    check(r && r.acted && r.mode === 'input' && (await guest('window.upInfo')) === 'a.txt:6', 'dist upload input failed: ' + JSON.stringify(r) + ' info=' + (await guest('window.upInfo')));
    r = await guest('(p=>{try{const f=window.__tvAct2;return Promise.resolve().then(()=>f(document,p)).catch(' + ${JSON.stringify(errOf)} + ')}catch(e){return{__tvError:String(e&&e.stack||e)}}})({action:"upload",phase:"run",target:{selector:"#dz"},files:[{name:"b.drawio",text:"<mxfile/>"}]})');
    check(r && r.acted && r.mode === 'drop' && (await guest('window.dropInfo')) === 'b.drawio:9', 'dist upload drop failed: ' + JSON.stringify(r) + ' info=' + (await guest('window.dropInfo')));
    await noErrs('dist upload');
    return { wcId: surface.getWebContentsId() };
  })()`);
  // 7) Screenshot of the guest does not hang and returns a painted frame.
  const guestWc = webContents.fromId(result.wcId);
  const img = await Promise.race([
    guestWc.capturePage(),
    new Promise((_, rej) => setTimeout(() => rej(new Error('guest capturePage timed out')), 12000)),
  ]);
  assert.ok(!img.isEmpty(), 'guest screenshot empty');
  console.log('PASS: dist-serialized snapshot/act/pick/evaluate/upload in a real guest, no page errors, screenshot ok');
  clearTimeout(timer); win.destroy(); app.quit();
}).catch(error => { console.error(error); win?.destroy(); app.exit(1); });
