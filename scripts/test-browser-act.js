#!/usr/bin/env node
// Isolated real Electron guests: no user tabs, sessions, or network requests.
const fs = require('fs');
const path = require('path');
if (!process.versions.electron) {
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], {
    stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }
  });
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow, webContents } = require('electron');
const assert = require('node:assert/strict');
const snapshot = require('../browser-snapshot');
const actOnBrowserPage = require('../browser-act');
const { runBrowserInput, parseKeySpec, releaseAll } = require('../electron/browser-input');
const root = path.join(__dirname, '..');
let win;
const timer = setTimeout(() => { console.error('Browser act test timed out'); app.exit(1); }, 120000);
app.whenReady().then(async () => {
  win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const source = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
  const start = source.indexOf('  function createAgentTerminal');
  const handler = source.slice(start, source.indexOf("\n  systemColorScheme.addEventListener('change'", start));
  const fixture = '<title>Shop</title>'
    + '<form id="f"><input aria-label="Search" value=""><input type="password" aria-label="Password" value="secret"></form>'
    + '<button class="dup" style="display:none">Hidden Dup</button><button class="dup" id="vis-dup">Visible Dup</button>'
    + '<div role="tab" id="tab-videos">Videos</div>'
    + '<button id="go">Go</button><a href="https://example.com/next">Next</a>'
    + '<button id="spawn-later">Spawn</button><div id="late-slot"></div>'
    + '<div id="mix"><button class="mb">MixSave Draft</button><button class="mb">MixSave</button><button class="mb">MixSave Extra</button></div>'
    + '<img id="hero-img" alt="Hero Banner" width="60" height="30" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">'
    + '<select id="color-sel" aria-label="Color"><option value="r">Red</option><option value="g">Green</option><option value="b">Blue</option></select>'
    + '<input type="checkbox" id="agree" aria-label="Agree"><input type="range" id="vol" min="0" max="100" value="10" aria-label="Volume">'
    + '<button id="dis-btn" disabled>Pending</button>'
    + '<canvas id="cv" width="160" height="80" style="display:block"></canvas>'
    + '<div id="dnd-src" draggable="true" style="width:40px;height:20px">Card</div><div id="dnd-dst" style="width:40px;height:20px">Col</div>'
    + '<div id="sh-host"></div>'
    + '<div style="height:2400px">tall page</div>'
    + '<script>window.counter=0;window.submitted=0;window.dupClicked=0;window.mixHit="";window.imgHit=0;window.selChanges=0;window.dndData="";window.shClicks=0;window.cvPt=null;window.wheelSum=0;window.wheelCount=0;window.evTypes=[];'
    + 'document.getElementById("f").addEventListener("submit",e=>{e.preventDefault();window.submitted++;});'
    + 'document.getElementById("vis-dup").addEventListener("click",()=>{window.dupClicked++;});'
    + 'document.querySelectorAll(".mb").forEach(b=>b.addEventListener("click",()=>{window.mixHit=b.textContent;}));'
    + 'document.getElementById("hero-img").addEventListener("click",()=>{window.imgHit++;});'
    + 'document.getElementById("color-sel").addEventListener("change",()=>{window.selChanges++;});'
    + 'document.getElementById("cv").addEventListener("click",e=>{window.cvPt={x:Math.round(e.offsetX),y:Math.round(e.offsetY),t:e.isTrusted};});'
    + 'document.getElementById("cv").addEventListener("dblclick",()=>window.evTypes.push("dbl"));'
    + 'document.getElementById("cv").addEventListener("contextmenu",e=>{e.preventDefault();window.evTypes.push("ctx");});'
    + 'document.getElementById("cv").addEventListener("wheel",e=>{e.preventDefault();window.wheelSum+=e.deltaY;window.wheelCount++;if(e.ctrlKey)window.evTypes.push("wctrl");},{passive:false});'
    + 'document.getElementById("dnd-src").addEventListener("dragstart",e=>e.dataTransfer.setData("text/plain","card-1"));'
    + 'document.getElementById("dnd-dst").addEventListener("dragover",e=>e.preventDefault());'
    + 'document.getElementById("dnd-dst").addEventListener("drop",e=>{e.preventDefault();window.dndData=e.dataTransfer.getData("text/plain");});'
    + 'const sr=document.getElementById("sh-host").attachShadow({mode:"open"});sr.innerHTML="<button id=sh-btn>Shadow Go</button><input id=sh-in value=hi><input id=sh-pw type=password value=topsecret>";sr.getElementById("sh-btn").onclick=()=>window.shClicks++;'
    + 'document.getElementById("go").addEventListener("click",e=>{window.counter++;e.target.textContent="Went "+window.counter;});'
    + 'document.getElementById("spawn-later").addEventListener("click",()=>{setTimeout(()=>{const b=document.createElement("button");b.id="late-btn";b.textContent="Ready Now";b.onclick=()=>b.remove();document.getElementById("late-slot").append(b);},40);});'
    + 'document.addEventListener("keydown",e=>{window.lastKey=e.key;});'
    + 'window.dragLog=[];["pointerdown","pointermove","pointerup","mousedown","mousemove","mouseup"].forEach(t=>document.addEventListener(t,e=>window.dragLog.push(t+":"+e.buttons+":"+Math.round(e.clientX)+","+Math.round(e.clientY)),true));</script>';
  const result = await win.webContents.executeJavaScript(`(async () => {
    const check = (value, message) => { if (!value) throw new Error(message); };
    const snapshotBrowserPage = ${snapshot.toString()};
    const actOnBrowserPage = ${actOnBrowserPage.toString()};
    const browserEvalProgram = ${actOnBrowserPage.browserEvalProgram.toString()};
    const browserWaitUntilProgram = ${actOnBrowserPage.browserWaitUntilProgram.toString()};
    const surface = document.createElement('webview');
    surface.style.cssText = 'display:flex;width:600px;height:400px';
    surface.src = 'data:text/html,' + encodeURIComponent(${JSON.stringify(fixture)});
    document.body.append(surface);
    await new Promise(resolve => surface.addEventListener('dom-ready', resolve, {once:true}));
    const entry = { id:'browser', type:'browser', url:'https://example.com/', browserContainer:document.body,
      _aim:null, _pulse:null, _hideCalls:0,
      _animateAgentCursor: aim => { entry._aim = aim; return Promise.resolve(true); },
      _agentCursorPulse: kind => { entry._pulse = kind; }, _hideAgentCursor: () => { entry._hideCalls++; },
      _agentAnnotate: spec => { entry._note = spec; return true; }, _clearAgentAnnotations: () => { entry._cleared = (entry._cleared || 0) + 1; },
      _followAgentTarget: fn => { entry._follow = fn; } };
    surface.className = 'browser-surface';
    // Chat pane with a merged right-panel browser page, backed by the same real webview.
    const panelPage = { _webReady:true, _webTabId:'wt1', hidden:false, _aim:null, _pulse:null, _hideCalls:0,
      _animateAgentCursor: aim => { panelPage._aim = aim; return Promise.resolve(true); },
      _agentCursorPulse: kind => { panelPage._pulse = kind; }, _hideAgentCursor: () => { panelPage._hideCalls++; },
      _agentAnnotate: spec => { panelPage._note = spec; return true; }, _clearAgentAnnotations: () => { panelPage._cleared = (panelPage._cleared || 0) + 1; },
      querySelector: sel => sel.includes('webview') ? surface : sel.includes('cfp-web-url') ? {value:''} : sel.includes('cfp-web-body') ? document.body : null };
    const panelPage2 = { _webReady:true, _webTabId:'wt2', hidden:true, _aim:null, _pulse:null, _hideCalls:0, _activated:0,
      _animateAgentCursor: aim => { panelPage2._aim = aim; return Promise.resolve(true); },
      _agentCursorPulse: kind => { panelPage2._pulse = kind; }, _hideAgentCursor: () => { panelPage2._hideCalls++; },
      _agentAnnotate: () => true, _clearAgentAnnotations: () => {},
      querySelector: sel => sel.includes('webview') ? surface : sel.includes('cfp-web-url') ? {value:''} : sel.includes('cfp-web-body') ? document.body : null };
    const chatEntry = { id:'chat', type:'terminal', threadHistory:true, _panelPage:panelPage, _panelPages:[panelPage, panelPage2], _opened:null };
    const workspace = {id:'workspace', terminals:[entry, chatEntry]}, workspaces = [workspace];
    const findTermById = id => id === entry.id ? {term:entry, ws:workspace} : id === chatEntry.id ? {term:chatEntry, ws:workspace} : null;
    const getWorkspaceTerminals = ws => ws.terminals;
    const activateWorkspace = () => {}; const activateTerminal = () => {}; const activateChatPanelTab = p => { p.hidden = false; p._activated = (p._activated || 0) + 1; };
    const chatPanelWebPages = t => t._panelPages || [t._panelPage].filter(Boolean);
    const chatPanelWebPage = (t, tabId) => { const pages = t._panelPage ? (t._panelPages || [t._panelPage]) : []; if (tabId) { const byId = pages.find(p => p._webTabId === tabId) || null; if (byId && byId.hidden) activateChatPanelTab(byId); return byId; } return pages.find(p => !p.hidden) || pages[0] || null; };
    const chatPanelWebUrl = t => t._panelPage ? 'https://example.com/shop' : null;
    const openChatBrowserPanel = (t, url) => { t._opened = url; t._panelPage = panelPage; return panelPage; };
    const serializeLayout = () => null; const findGroupContainingTerm = () => null;
    const activeWsId = 'workspace'; const findWs = id => workspaces.find(w => w.id === id); const SPLIT_MIN_PX = 200; const saveState = () => {};
    ${handler}
    const settled = async (id, res) => { const r = await res; await _agentSettling.get(id); return r; }; // the checks read the page directly, not through a request that waits for the input
    const act = params => settled(entry.id, handleAgentRequest({method:'act', params:{paneId:entry.id, ...params}}));
    const read = () => handleAgentRequest({method:'read', params:{paneId:entry.id}});
    const guest = code => surface.executeJavaScript(code);

    const snap = await read();
    check(snap.accessible, 'Cannot read fixture page');
    check(snap.controls[0].ref === 'c0' && snap.links[0].ref === 'l0', 'Snapshot refs missing: ' + JSON.stringify({c:snap.controls[0]?.ref,l:snap.links[0]?.ref}));

    // Click by visible text: guest counter moves, cursor dove to the button.
    const click = await act({action:'click', target:{text:'Go'}});
    check(click.acted, 'Click by text failed: ' + JSON.stringify(click));
    check(entry._pulse === 'click', 'Cursor pulse not fired for click');
    check(entry._aim && entry._aim.viewport && entry._aim.label === 'Click Go' && entry._aim.rect && entry._aim.rect.width > 0, 'Cursor did not aim at the button: ' + JSON.stringify(entry._aim));
    check(typeof entry._follow === 'function', 'Cursor did not anchor to its target for scroll-following');
    check(await guest('window.counter') === 1, 'Guest click counter did not move');

    // Type by label, then append by ref.
    const typed = await act({action:'type', target:{label:'Search'}, text:'cats'});
    check(typed.acted && typed.valueLength === 4, 'Type by label failed: ' + JSON.stringify(typed));
    check(await guest('document.querySelector("input").value') === 'cats', 'Typed value did not land in the field');
    const appended = await act({action:'type', target:{ref:'c0'}, text:'!', clear:false});
    check(appended.acted && await guest('document.querySelector("input").value') === 'cats!', 'Append by ref failed');

    // Password fields refuse typing.
    const pw = await act({action:'type', target:{label:'Password'}, text:'hunter2'});
    check(!pw.acted && /password/i.test(pw.reason), 'Password typing not refused: ' + JSON.stringify(pw));

    // Hover does not click; unknown ref and bad action report/throw cleanly.
    const hover = await act({action:'hover', target:{selector:'#go'}});
    check(hover.acted && await guest('window.counter') === 1, 'Hover clicked the button');
    const gone = await act({action:'click', target:{ref:'c99'}});
    check(!gone.acted && /ref c99/.test(gone.reason), 'Stale ref not reported: ' + JSON.stringify(gone));
    let threw = false;
    try { await act({action:'explode', target:{text:'Go'}}); } catch { threw = true; }
    check(threw, 'Invalid action accepted');

    // Scroll, key press and wait.
    const scrolled = await act({action:'scroll', dy:600});
    check(scrolled.acted, 'Scroll failed: ' + JSON.stringify(scrolled));
    let elapsed = 0;
    while (elapsed < 3000 && !(await guest('scrollY') > 0)) { await new Promise(r => setTimeout(r, 200)); elapsed += 200; }
    check(await guest('scrollY') > 0, 'Page did not scroll');
    const pressed = await act({action:'press', key:'Escape'});
    check(pressed.acted, 'Press failed: ' + JSON.stringify(pressed));
    const waited = await act({action:'wait', ms:10});
    check(waited.acted && waited.waitedMs === 10, 'Wait failed');

    // Chat pane: list exposes the panel, read/act route to the merged panel browser.
    const chatAct = params => settled(chatEntry.id, handleAgentRequest({method:'act', params:{paneId:chatEntry.id, ...params}}));
    const listed = await handleAgentRequest({method:'list', params:{}});
    const chatDesc = listed.workspaces[0].panes.find(p => p.id === chatEntry.id);
    check(chatDesc.panelBrowser?.url === 'https://example.com/shop', 'list does not expose panelBrowser: ' + JSON.stringify(chatDesc));
    const chatSnap = await handleAgentRequest({method:'read', params:{paneId:chatEntry.id, maxChars:200}});
    check(chatSnap.accessible && chatSnap.via === 'chat-panel' && chatSnap.controls[0].ref === 'c0', 'Chat-panel read failed: ' + JSON.stringify(chatSnap).slice(0, 200));
    const chatClick = await chatAct({action:'click', target:{selector:'#go'}});
    check(chatClick.acted && chatClick.via === 'chat-panel', 'Chat-panel click failed: ' + JSON.stringify(chatClick));
    check(panelPage._pulse === 'click' && panelPage._aim && /^Click( |$)/.test(panelPage._aim.label), 'Panel cursor did not dive');
    check(panelPage._hideCalls === 0, 'Panel cursor hid between workflow steps');
    check(await guest('window.counter') === 2, 'Panel click did not reach the page');
    // Multi-tab panel routing: tabId activates + targets the chosen tab; unknown tabId rejects; newTab creates.
    const counterBeforeTab = await guest('window.counter');
    const tabClick = await chatAct({action:'click', target:{selector:'#go'}, tabId:'wt2'});
    check(tabClick.acted && tabClick.tabId === 'wt2' && panelPage2._activated >= 1 && (await guest('window.counter')) === counterBeforeTab + 1, 'tabId act routing failed: ' + JSON.stringify(tabClick));
    let badTabRejected = false;
    try { await chatAct({action:'click', target:{selector:'#go'}, tabId:'wt99'}); } catch { badTabRejected = true; }
    check(badTabRejected, 'unknown tabId must be rejected');
    const navTab = await handleAgentRequest({method:'navigate', params:{paneId:chatEntry.id, url:'https://example.com/tab3', newTab:true}});
    check(navTab.via === 'chat-panel' && navTab.tabId && chatEntry._opened === 'https://example.com/tab3', 'newTab navigate failed: ' + JSON.stringify(navTab));
    chatEntry._panelPage = null;
    const navNew = await handleAgentRequest({method:'navigate', params:{paneId:chatEntry.id, url:'https://example.com/fresh'}});
    check(navNew.via === 'chat-panel' && chatEntry._opened === 'https://example.com/fresh', 'Chat-panel navigate (open new) failed: ' + JSON.stringify(navNew));

    // Non-browser panes are rejected.
    entry.type = 'terminal';
    let rejected = false;
    try { await act({action:'click', target:{text:'Go'}}); } catch { rejected = true; }
    check(rejected, 'Act on a terminal pane accepted');
    entry.type = 'browser';

    // Direct guest contract: resolve reports a viewport point inside the page.
    // (Reload the fixture first: the chat-navigate above may have replaced it.)
    await new Promise(res => { surface.addEventListener('dom-ready', res, { once: true }); surface.src = 'data:text/html,' + encodeURIComponent(${JSON.stringify(fixture)}); });
    const resolved = await guest('(async () => { const f = ' + actOnBrowserPage.toString() + '; return f(document, {action:"click", phase:"resolve", target:{text:"Go"}}); })()');
    check(resolved.found && resolved.x >= 0 && resolved.viewport.w > 0, 'Guest resolve contract broken');
    // Cursor persistence: no hide across steps; finish:true on the last act fades it.
    check(entry._hideCalls === 0, 'Cursor hid between workflow steps');
    const finished = await act({action:'click', target:{selector:'#go'}, finish:true});
    check(finished.acted && entry._hideCalls === 1, 'finish:true did not fade the cursor at workflow end');
    // Comment: paints via the host, persists until a later finish clears it.
    let badComment = false;
    try { await act({action:'comment', target:{selector:'#go'}}); } catch { badComment = true; }
    check(badComment, 'Comment without text accepted');
    const noted = await act({action:'comment', target:{selector:'#go'}, text:'Check this button?', shape:'circle'});
    check(noted.acted && entry._note && entry._note.text === 'Check this button?' && entry._note.shape === 'circle' && typeof entry._note.resolve === 'function', 'Comment did not paint: ' + JSON.stringify(noted));
    check(entry._hideCalls === 1, 'Cursor hid after comment (must persist)');
    const fin2 = await act({action:'click', target:{selector:'#go'}, finish:true});
    check(fin2.acted && entry._cleared === 2, 'finish did not clear comments (cleared=' + entry._cleared + ')');
    // Hidden-duplicate CSS selector skips hidden node and clicks visible one.
    const dup = await act({action:'click', target:{selector:'.dup'}});
    check(dup.acted && await guest('window.dupClicked') === 1, 'Hidden duplicate selector fallback failed: ' + JSON.stringify(dup));
    // role="tab" is indexed in snapshot and clickable by text.
    const fastSnap = await handleAgentRequest({method:'read', params:{paneId:entry.id, noText:true}});
    check(fastSnap.accessible && fastSnap.text === '' && fastSnap.controls.some(c => c.type === 'tab' && c.label === 'Videos'), 'Fast noText snapshot / role=tab indexing failed');
    // Ref targets from that snapshot convert to points for the fast-native batch
    // path (hitTest echo carries a rect; the element-prepare path's hit never does).
    const goRef = fastSnap.controls.find(c => c.tag === 'button' && /^Went/.test(c.label || ''))?.ref;
    check(!!goRef, 'Snapshot did not return a ref for the Go button: ' + JSON.stringify(fastSnap.controls?.map(c => c.ref + ':' + c.label)));
    // Single-shot type + submit invokes form.requestSubmit().
    const sub = await act({action:'type', target:{label:'Search'}, text:'fast query', submit:true});
    check(sub.acted && await guest('window.submitted') === 1, 'type submit did not fire form submit');
    // Batched steps with optional miss, waitFor appear, click, waitFor gone, and inline read.
    const batch = await act({
      steps: [
        { action:'click', target:{text:'No Cookie Banner Here'}, optional:true },
        { action:'click', target:{selector:'#spawn-later'} },
        { action:'waitFor', target:{selector:'#late-btn'}, timeoutMs:2000 },
        { action:'click', target:{selector:'#late-btn'} },
        { action:'waitFor', target:{selector:'#late-btn'}, gone:true, timeoutMs:2000 },
      ],
      read: { noText: true },
      finish: true,
    });
    check(batch.ok && batch.count === 5 && batch.results[0].skipped === true && batch.results[4].gone === true && batch.snapshot?.accessible, 'Batched steps failed: ' + JSON.stringify(batch));
    // Batch aborts early on non-optional failure.
    const badBatch = await act({
      steps: [
        { action:'click', target:{text:'Definitely Missing'} },
        { action:'click', target:{selector:'#go'} },
      ],
    });
    check(!badBatch.ok && badBatch.failedIndex === 0 && badBatch.count === 1, 'Non-optional batch step did not abort early');
    // Batched follow phase reports tracked cursor + note coordinates in one call.
    await act({action:'comment', target:{selector:'#go'}, id:'n1', text:'Pinned'});
    const flw = await guest('window.__tvAct2(document, {phase:"follow"})');
    check(flw && flw.cur && flw.notes?.n1 && flw.cur.viewport.w > 0, 'Batched follow phase failed: ' + JSON.stringify(flw));
    // Instant scroll updates scrollY immediately on return.
    await guest('window.scrollTo(0, 0)');
    const instScroll = await act({action:'scroll', dy:300});
    check(instScroll.acted && instScroll.scrollY >= 200, 'Instant scroll did not report updated scrollY: ' + JSON.stringify(instScroll));
    // Drag: press-and-move — down with buttons=1 at the start, moves held, up at the end; no click.
    await guest('window.scrollTo(0, 0); window.dragLog.length = 0;');
    const counterBeforeDrag = await guest('window.counter');
    const dragged = await act({action:'drag', target:{x:20,y:20}, to:{x:120,y:80}, segments:4, durationMs:0});
    check(dragged.acted && dragged.dragFrom.x === 20 && dragged.dragTo.x === 120 && dragged.dragTo.y === 80, 'Drag by points failed: ' + JSON.stringify(dragged));
    const dragLog = await guest('window.dragLog.join(" ")');
    check(/pointerdown:1:20,20/.test(dragLog) && /mousedown:1:20,20/.test(dragLog) && /mousemove:1:120,80/.test(dragLog) && /mouseup:0:120,80/.test(dragLog), 'Drag event sequence wrong: ' + dragLog);
    check(dragLog.indexOf('mousedown:1') < dragLog.indexOf('mousemove:1') && dragLog.indexOf('mousemove:1') < dragLog.lastIndexOf('mouseup:0'), 'Drag order wrong: ' + dragLog);
    check(await guest('window.counter') === counterBeforeDrag, 'Drag fired a click');
    // Element-to-element drag ends at the destination center.
    const dragEl = await act({action:'drag', target:{selector:'#go'}, to:{selector:'#spawn-later'}, segments:2, durationMs:0});
    check(dragEl.acted && dragEl.dragTo && dragEl.dragTo.x > 0, 'Element drag failed: ' + JSON.stringify(dragEl));
    check(await guest('window.counter') === counterBeforeDrag, 'Element drag fired a click on the source');
    // Drag without a "to" target is rejected by host validation.
    let dragRejected = false;
    try { await act({action:'drag', target:{x:1,y:1}}); } catch { dragRejected = true; }
    check(dragRejected, 'Drag without to-target accepted');
    // Compiled drawing default: no segments/durationMs -> dense straight stroke.
    await guest('window.scrollTo(0, 0); window.dragLog.length = 0;');
    const drawn = await act({action:'drag', points:[{x:20,y:150},{x:180,y:150}]});
    check(drawn.acted, 'Compiled drag failed: ' + JSON.stringify(drawn));
    const drawLog = (await guest('window.dragLog.join(" ")')).split(' ').filter(s => s.startsWith('mousemove:1:') || s.startsWith('pointermove:1:'));
    check(drawLog.length > 10, 'Compiled drag should emit many moves for a 160px line, got ' + drawLog.length + ': ' + drawLog.join(' '));
    check(drawLog.every(s => /,150$/.test(s)), 'Compiled straight drag wobbled off y=150: ' + drawLog.join(' '));
    // P0: probe-verified effects, in-batch checkpoints, degraded screenshot feedback.
    await guest('window.scrollTo(0, 0)');
    const counterNow = await guest('window.counter');
    const probedClick = await act({action:'click', target:{selector:'#go'}, probe:'window.counter'});
    check(probedClick.acted && probedClick.dispatched && probedClick.probe?.changed === true && probedClick.probe.after === counterNow + 1, 'probe-changed click failed: ' + JSON.stringify(probedClick));
    check(probedClick.viewport?.w > 0, 'act viewport echo missing: ' + JSON.stringify(probedClick));
    const noEffect = await act({action:'hover', target:{selector:'#go'}, probe:'window.counter'});
    check(!noEffect.acted && noEffect.noEffect && noEffect.probe?.changed === false, 'probe no-effect not detected: ' + JSON.stringify(noEffect));
    const batchAbort = await act({steps:[{action:'hover', target:{selector:'#go'}, probe:'window.counter'}, {action:'click', target:{selector:'#go'}}]});
    check(batchAbort.ok === false && batchAbort.failedIndex === 0 && (await guest('window.counter')) === counterNow + 1, 'batch did not abort on no-effect probe: ' + JSON.stringify(batchAbort));
    const cpClick = await act({action:'click', target:{selector:'#go'}, checkpoint:{probe:'window.counter', screenshot:true}});
    check(cpClick.acted && cpClick.checkpoint?.probe === counterNow + 2, 'checkpoint probe failed: ' + JSON.stringify(cpClick));
    check(typeof cpClick.checkpoint?.screenshotError === 'string', 'checkpoint screenshot failure must degrade to screenshotError: ' + JSON.stringify(cpClick.checkpoint));
    const shotDegraded = await act({action:'wait', ms:1, screenshot:true});
    check(shotDegraded.acted && typeof shotDegraded.screenshotError === 'string', 'inline screenshot failure must degrade, not throw: ' + JSON.stringify(shotDegraded));
    const outsideClick = await act({action:'click', target:{x:99999, y:10}});
    check(!outsideClick.acted, 'out-of-viewport click claimed acted: ' + JSON.stringify(outsideClick));
    // P1/P2: stroke echo, shifted-key glyphs, destructive gate, viewport-change tripwire.
    check(drawn.stroke?.count > 10 && drawn.stroke?.snappedClosed === false && !drawn.stroke?.emittedPoints, 'compiled stroke echo missing: ' + JSON.stringify(drawn.stroke));
    const drawnVerbose = await act({action:'drag', points:[{x:20,y:170},{x:180,y:170}], verbose:true});
    check(drawnVerbose.stroke?.emittedPoints?.length === drawnVerbose.stroke?.count, 'verbose stroke emittedPoints missing: ' + JSON.stringify(drawnVerbose.stroke)?.slice(0, 300));
    await act({action:'press', key:'Shift+1'});
    check((await guest('window.lastKey')) === '!', 'Shift+1 must report key "!" (DOM path), got ' + await guest('window.lastKey'));
    await act({action:'press', key:'Shift+a'});
    check((await guest('window.lastKey')) === 'A', 'Shift+a must report key "A" (DOM path), got ' + await guest('window.lastKey'));
    let deleteRejected = false;
    try { await act({action:'press', key:'Delete'}); } catch { deleteRejected = true; }
    check(deleteRejected, 'destructive Delete without probe must be rejected');
    const delProbed = await act({action:'press', key:'Delete', probe:'window.counter'});
    check(delProbed.probe?.changed === false && !delProbed.acted && delProbed.noEffect, 'probed Delete with no effect must report no-effect: ' + JSON.stringify(delProbed));
    surface.style.width = '500px';
    // Poll for the guest to apply the resize (fixed 250ms sleeps flaked under load).
    for (let i = 0; i < 60 && (await guest('window.innerWidth')) !== 500; i++) await new Promise(r => setTimeout(r, 50));
    const resizedClick = await act({action:'click', target:{selector:'#go'}});
    check(resizedClick.viewportChanged === true, 'viewportChanged not flagged after resize: ' + JSON.stringify(resizedClick));
    surface.style.width = '600px';
    for (let i = 0; i < 60 && (await guest('window.innerWidth')) !== 600; i++) await new Promise(r => setTimeout(r, 50));
    // Physical dispatch: a covered element target must hit the overlay, not click through it.
    await guest('window.scrollTo(0, 0); document.getElementById("ovl")?.remove(); window.__ovl = 0; (() => { const d = document.createElement("div"); const r = document.getElementById("go").getBoundingClientRect(); d.id = "ovl"; d.style.cssText = "position:fixed;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px;background:red"; d.onclick = () => { window.__ovl = 1; }; document.body.append(d); })()');
    const counterBeforeCover = await guest('window.counter');
    const coveredClick = await act({action:'click', target:{selector:'#go'}});
    check(coveredClick.acted && coveredClick.hit?.tag === 'div' && (await guest('window.counter')) === counterBeforeCover && (await guest('window.__ovl')) === 1, 'covered click must hit the overlay physically: ' + JSON.stringify(coveredClick));
    await guest('document.getElementById("ovl").remove()');
    // Right-button contextmenu fires AFTER mouseup (Windows/native parity), incl. right drags.
    await guest('window.__ctxOrder = []; document.addEventListener("contextmenu", () => window.__ctxOrder.push("contextmenu"), true); document.addEventListener("mouseup", () => window.__ctxOrder.push("mouseup"), true);');
    await act({action:'click', target:{selector:'#go'}, button:'right'});
    const ctxOrder = await guest('window.__ctxOrder.join(",")');
    check(ctxOrder.indexOf('mouseup') >= 0 && ctxOrder.indexOf('contextmenu') > ctxOrder.indexOf('mouseup'), 'DOM right-click contextmenu must follow mouseup: ' + ctxOrder);
    await guest('window.__ctxOrder.length = 0; window.scrollTo(0, 0); window.dragLog.length = 0;');
    await act({action:'drag', points:[{x:20,y:30},{x:120,y:30}], button:'right'});
    const ctxDragOrder = await guest('window.__ctxOrder.join(",")');
    check(ctxDragOrder.indexOf('mouseup') >= 0 && ctxDragOrder.indexOf('contextmenu') > ctxDragOrder.indexOf('mouseup'), 'DOM right-drag contextmenu must follow mouseup: ' + ctxDragOrder);
    // Split mouseUp moves to the release point before lifting.
    await guest('window.scrollTo(0, 0); window.dragLog.length = 0;');
    await act({action:'mouseDown', target:{x:20,y:20}});
    await act({action:'move', target:{x:60,y:20}});
    await act({action:'mouseUp', target:{x:120,y:20}});
    const splitLog = await guest('window.dragLog.join(" ")');
    check(/pointermove:1:120,20/.test(splitLog) && splitLog.indexOf('pointermove:1:120,20') < splitLog.indexOf('mouseup:0:120,20'), 'split mouseUp must move to release point first: ' + splitLog);
    // Click holdMs dwell (DOM path).
    await guest('window.__hold = []; const g = document.getElementById("go"); g.onpointerdown = () => window.__hold.push(performance.now()); g.onpointerup = () => window.__hold.push(performance.now()); true;');
    await act({action:'click', target:{selector:'#go'}, holdMs:150});
    const holdDiffDom = await guest('window.__hold.length >= 2 ? Math.round(window.__hold[1] - window.__hold[0]) : -1');
    check(holdDiffDom >= 100, 'click holdMs dwell missing (DOM): ' + holdDiffDom);
    // Skydive-style compact primitives: actions[] alias, mouse_move/left_click
    // with top-level {x,y}, key with keys[] array.
    await guest('window.scrollTo(0, 0)');
    const goRectAlias = await guest('(()=>{const r=document.getElementById("go").getBoundingClientRect(); return {x:Math.round(r.x + r.width / 2), y:Math.round(r.y + r.height / 2)};})()');
    const counterAlias0 = await guest('window.counter');
    const aliasBatch = await act({actions:[{action:'mouse_move', x:goRectAlias.x, y:goRectAlias.y}, {action:'left_click', x:goRectAlias.x, y:goRectAlias.y}]});
    check(aliasBatch.ok && (await guest('window.counter')) === counterAlias0 + 1, 'Skydive-style actions[] aliases failed: ' + JSON.stringify(aliasBatch));
    const keyAlias = await act({action:'key', keys:['Escape']});
    check(keyAlias.acted, 'key/keys[] alias failed: ' + JSON.stringify(keyAlias));
    const hotkeyAlias = await act({action:'hotkey', keys:['Control', 'a']});
    check(hotkeyAlias.acted, 'hotkey keys[] alias failed: ' + JSON.stringify(hotkeyAlias));
    // User takeover latch: acts refuse while the user holds control.
    entry._tvTakeover = true;
    const counterBeforeTakeover = await guest('window.counter');
    const blockedClick = await act({action:'click', target:{selector:'#go'}});
    check(!blockedClick.acted && /taken control/i.test(blockedClick.reason || '') && (await guest('window.counter')) === counterBeforeTakeover, 'takeover must refuse acts: ' + JSON.stringify(blockedClick));
    const blockedBatch = await act({steps:[{action:'click', target:{selector:'#go'}}]});
    check(blockedBatch.ok === false && blockedBatch.failedIndex === 0, 'takeover must refuse batches: ' + JSON.stringify(blockedBatch));
    entry._tvTakeover = false;
    // P0 fast-native path: stub browserInput, verify hit echo + honest acted + batch abort.
    window.__fastOps = [];
    window.electronAPI = { browserInput: async (target, op) => { window.__fastOps.push(op.op); return { ok:true, zoom:1, x:op.x || 0, y:op.y || 0, count:Array.isArray(op.ops) ? op.ops.length : 1, results:[] }; } };
    await guest('window.__fastOps=[]; window.scrollTo(0, 0)');
    const cvMid = await guest('(()=>{const r=document.getElementById("cv").getBoundingClientRect(); return {x:Math.round(r.x + r.width / 2), y:Math.round(r.y + r.height / 2)};})()');
    const fastClick = await act({action:'click', target:{x:cvMid.x, y:cvMid.y}});
    check(fastClick.acted && fastClick.dispatched && fastClick.hit?.tag === 'canvas' && fastClick.viewport?.w > 0, 'fast-path hit echo failed: ' + JSON.stringify(fastClick));
    const fastOutside = await act({action:'click', target:{x:99999, y:10}});
    check(!fastOutside.acted && fastOutside.outOfViewport && /outside/.test(fastOutside.reason || ''), 'fast-path out-of-viewport not flagged: ' + JSON.stringify(fastOutside));
    const fastBatch = await act({steps:[{action:'click', target:{x:99999, y:10}}, {action:'click', target:{x:cvMid.x, y:cvMid.y}}]});
    check(fastBatch.ok === false && fastBatch.failedIndex === 0, 'fast batch did not abort on out-of-viewport step: ' + JSON.stringify(fastBatch));
    // Refs aim at the element where it is now; only fast:true uses the points of the earlier snapshot, as
    // ONE native batch IPC (stub records a single 'batch' op for 3 clicks).
    window.__fastOps.length = 0;
    const refBatch = await act({ steps: [
      { action:'click', target:{ref:goRef} }, { action:'click', target:{ref:goRef} }, { action:'click', target:{ref:goRef} },
    ] });
    check(refBatch.ok && refBatch.results.every(r => r.hit?.tag === 'button'), 'Ref batch missed its button: ' + JSON.stringify(refBatch.results));
    window.__fastOps.length = 0;
    const fastRefs = await act({ fast: true, steps: [1, 2, 3].map(() => ({ action:'click', target:{ref:goRef} })) });
    check(fastRefs.ok, 'fast ref batch failed: ' + JSON.stringify(fastRefs));
    check(window.__fastOps.filter(op => op === 'batch').length === 1 && window.__fastOps.length === 1, 'Ref batch was not one coalesced browserInput batch: ' + JSON.stringify(window.__fastOps));
    delete window.electronAPI;
    // inspect/dryRun resolve without dispatching: counter must not move.
    const inspEl = await act({action:'inspect', target:{selector:'#go'}});
    check(inspEl.inspected && inspEl.found && inspEl.hit?.tag === 'button', 'inspect (element) failed: ' + JSON.stringify(inspEl));
    const inspPt = await act({action:'inspect', target:{x:cvMid.x, y:cvMid.y}});
    check(inspPt.inspected && inspPt.found && inspPt.hit?.tag === 'canvas', 'inspect (point) failed: ' + JSON.stringify(inspPt));
    const counterPreDry = await guest('window.counter');
    const dry = await act({dryRun:true, steps:[{action:'click', target:{selector:'#go'}}, {action:'click', target:{x:cvMid.x, y:cvMid.y}}]});
    check(dry.dryRun && dry.ok && dry.plan.every(e => e.found && e.dispatched === false), 'dryRun plan failed: ' + JSON.stringify(dry));
    check((await guest('window.counter')) === counterPreDry, 'dryRun dispatched input (counter moved)');
    // baseRevision fencing: mutate the scene, then an act pinned to the old revision is refused.
    const revSnap = await handleAgentRequest({method:'read', params:{paneId:entry.id, noText:true}});
    await guest('document.body.appendChild(document.createElement("div"))');
    await guest('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
    const fenced = await act({action:'click', target:{selector:'#go'}, baseRevision: revSnap.revision});
    check(fenced.staleScene === true && fenced.acted === false, 'baseRevision fencing failed: ' + JSON.stringify(fenced));
    check((await guest('window.counter')) === counterPreDry, 'fenced act dispatched anyway');
    // Repeat guard: 4th identical click with no scene change is refused.
    for (let k = 0; k < 3; k++) {
      const inert = await act({action:'click', target:{selector:'#late-slot'}});
      check(inert.acted, 'inert click ' + (k + 1) + ' refused early: ' + JSON.stringify(inert));
    }
    const fourth = await act({action:'click', target:{selector:'#late-slot'}});
    check(fourth.acted === false && /Repeat guard/.test(fourth.reason || ''), 'repeat guard did not trip on 4th identical click: ' + JSON.stringify(fourth));
    // actAbort stops a running batch at the next step boundary.
    const abortBatch = act({steps:[{action:'click', target:{selector:'#go'}}, {action:'wait', ms:1500}, {action:'click', target:{selector:'#go'}}]});
    await new Promise(r => setTimeout(r, 200));
    await handleAgentRequest({method:'actAbort', params:{paneId:entry.id}});
    const abortRes = await abortBatch;
    check(abortRes.ok === false && abortRes.count < 3 && /Aborted/.test(abortRes.reason || ''), 'actAbort did not stop the batch: ' + JSON.stringify(abortRes));
    // Navigate with a panel page already open loads into its webview (last: moves the guest).
    // Rich snapshot metadata, targeting (nth/exact/role/alt/offset/shadow DOM), forms, and input actions.
    const rich = await read();
    check(rich.viewport?.w > 0 && rich.scroll?.h >= 2400, 'Snapshot viewport/scroll missing: ' + JSON.stringify(rich.viewport));
    check(Array.isArray(rich.controls[0].rect) && rich.controls[0].rect.length === 4, 'Snapshot control rect missing');
    check(rich.controls.some(c => c.tag === 'canvas') && rich.controls.some(c => c.label === 'Shadow Go'), 'Snapshot missing canvas or shadow control');
    check(rich.controls.find(c => c.label === 'Color')?.options?.length === 3, 'Snapshot missing select options');
    check((await act({action:'click', target:{text:'MixSave'}})).acted && await guest('window.mixHit') === 'MixSave', 'Exact preference failed without nth');
    check((await act({action:'click', target:{text:'MixSave', nth:1}})).acted && await guest('window.mixHit') === 'MixSave', 'nth:1 mixed order failed: ' + await guest('window.mixHit'));
    check((await act({action:'click', target:{text:'MixSave', nth:0}})).acted && await guest('window.mixHit') === 'MixSave Draft', 'nth:0 mixed order failed');
    check(!(await act({action:'click', target:{text:'MixSav', exact:true}})).acted, 'exact:true matched substring');
    check((await act({action:'click', target:{role:'img', name:'Hero Banner'}})).acted && await guest('window.imgHit') === 1, 'role=img alt match failed');
    check((await act({action:'click', target:{selector:'#cv', offset:{x:-40, y:20}}})).acted && Math.abs((await guest('window.cvPt.x')) - 40) <= 2, 'offset click failed');
    check((await act({action:'dblclick', target:{selector:'#cv'}})).acted && (await guest('window.evTypes.includes("dbl")')), 'dblclick failed');
    check((await act({action:'click', target:{selector:'#cv'}, button:'right'})).acted && (await guest('window.evTypes.includes("ctx")')), 'right click failed');
    check((await act({action:'wheel', target:{selector:'#cv'}, dy:120, modifiers:['ctrl']})).acted && await guest('window.wheelSum') === 120 && await guest('window.evTypes.includes("wctrl")'), 'wheel ctrl failed');
    check((await act({action:'drag', target:{selector:'#dnd-src'}, to:{selector:'#dnd-dst'}})).acted && await guest('window.dndData') === 'card-1', 'HTML5 DnD failed');
    const selRes = await act({action:'select', target:{label:'Color'}, label:'Green'});
    check(selRes.acted && selRes.selected?.[0]?.value === 'g' && await guest('window.selChanges') === 1, 'select failed');
    const chk1 = await act({action:'check', target:{label:'Agree'}, checked:true});
    const chk2 = await act({action:'check', target:{label:'Agree'}, checked:true});
    check(chk1.acted && chk1.checked && chk1.changed && chk2.acted && !chk2.changed, 'check idempotency failed');
    check((await act({action:'type', target:{label:'Volume'}, text:'75'})).acted && await guest('document.getElementById("vol").value') === '75', 'range input type failed');
    check((await act({action:'click', target:{role:'button', name:'Shadow Go'}})).acted && await guest('window.shClicks') === 1, 'shadow DOM click failed');
    await guest('document.getElementById("sh-host").shadowRoot.getElementById("sh-pw").focus()');
    check(!(await act({action:'type', text:'leak'})).acted && !(await act({action:'paste', text:'leak'})).acted, 'focused shadow password not refused');
    // DOM Shift+ArrowLeft backward selection & type-at-caret.
    await act({action:'type', target:{label:'Search'}, text:'abcd'});
    await act({action:'press', key:'Shift+ArrowLeft', repeat:2});
    await act({action:'press', key:'Backspace', probe:'document.querySelector("input").value'});
    await act({action:'type', text:'Z'});
    check(await guest('document.querySelector("input").value') === 'abZ', 'DOM Shift+ArrowLeft/caret insert failed: ' + await guest('document.querySelector("input").value'));
    // waitFor enabled:true.
    await guest('setTimeout(()=>document.getElementById("dis-btn").disabled=false, 40)');
    check((await act({action:'waitFor', target:{selector:'#dis-btn'}, enabled:true, timeoutMs:2000})).acted, 'waitFor enabled failed');
    // === Turbo (fast/turbo) + waitFor.until mega-block ===
    // Cursor suppression: a fast step must not animate/pulse the cursor.
    await guest('window.scrollTo(0, 0)');
    entry._aim = null; entry._pulse = null;
    const counterTurbo0 = await guest('window.counter');
    const turboClick = await act({action:'click', target:{selector:'#go'}, fast:true});
    check(turboClick.acted && (await guest('window.counter')) === counterTurbo0 + 1, 'turbo click failed: ' + JSON.stringify(turboClick));
    check(entry._aim === null && entry._pulse === null, 'turbo click still animated/pulsed the cursor: aim=' + JSON.stringify(entry._aim) + ' pulse=' + entry._pulse);
    // Non-fast click still animates (preservation).
    entry._aim = null; entry._pulse = null;
    check((await act({action:'click', target:{selector:'#go'}})).acted && entry._aim && entry._pulse === 'click', 'non-fast click lost cursor animation');
    // Per-step turbo alias.
    entry._aim = null; entry._pulse = null;
    const counterTurbo1 = await guest('window.counter');
    check((await act({action:'click', target:{selector:'#go'}, turbo:true})).acted && (await guest('window.counter')) === counterTurbo1 + 1, 'step turbo:true alias click failed');
    check(entry._aim === null && entry._pulse === null, 'turbo alias step animated the cursor');
    // Fast hover ignores segments/durationMs (single discrete move); normal hover still paces.
    let tFastHover = Date.now();
    check((await act({action:'hover', target:{selector:'#go'}, segments:40, durationMs:1000, fast:true})).acted, 'turbo hover failed');
    const fastHoverMs = Date.now() - tFastHover;
    check(fastHoverMs < 400, 'turbo hover still paced: ' + fastHoverMs + 'ms');
    let tNormHover = Date.now();
    check((await act({action:'hover', target:{selector:'#go'}, segments:5, durationMs:150})).acted, 'normal hover failed');
    check(Date.now() - tNormHover >= 100, 'normal hover lost its duration pacing: ' + (Date.now() - tNormHover) + 'ms');
    // Fast drag: no stroke compilation/pacing; stroke echoes fast + legacy vertex count.
    await guest('window.scrollTo(0, 0); window.dragLog.length = 0;');
    let tFastDrag = Date.now();
    const turboDrag = await act({action:'drag', points:[{x:20,y:150},{x:180,y:150}], fast:true});
    const fastDragMs = Date.now() - tFastDrag;
    check(turboDrag.acted && turboDrag.stroke?.fast === true && turboDrag.stroke?.segments === 1, 'turbo drag stroke echo wrong: ' + JSON.stringify(turboDrag.stroke));
    check(fastDragMs < 400, 'turbo drag still paced: ' + fastDragMs + 'ms');
    const turboDragLog = await guest('window.dragLog.join(" ")');
    check(/pointerdown:1:20,150/.test(turboDragLog) && /mousemove:1:180,150/.test(turboDragLog) && /mouseup:0:180,150/.test(turboDragLog), 'turbo drag event sequence wrong: ' + turboDragLog);
    // Fast type ignores delayMs/DOM per-char pacing; normal type still honors it.
    let tFastType = Date.now();
    const turboType = await act({action:'type', target:{label:'Search'}, text:'fasttype', delayMs:25, fast:true});
    const fastTypeMs = Date.now() - tFastType;
    check(turboType.acted && (await guest('document.querySelector("input").value')) === 'fasttype', 'turbo type failed: ' + JSON.stringify(turboType));
    check(fastTypeMs < 200, 'turbo type still honored delayMs: ' + fastTypeMs + 'ms');
    let tNormType = Date.now();
    check((await act({action:'type', target:{label:'Search'}, text:'normaltype', delayMs:25})).acted, 'normal delayed type failed');
    check(Date.now() - tNormType >= 180, 'normal type lost delayMs pacing: ' + (Date.now() - tNormType) + 'ms');
    // Global turbo batch + per-step inheritance inside one call.
    await guest('window.scrollTo(0, 0)');
    const counterTurbo2 = await guest('window.counter');
    const turboBatch = await act({turbo:true, steps:[{action:'click', target:{selector:'#go'}}, {action:'type', target:{label:'Search'}, text:'zz'}, {action:'press', key:'Escape'}]});
    check(turboBatch.ok && (await guest('window.counter')) === counterTurbo2 + 1 && (await guest('document.querySelector("input").value')) === 'zz', 'global turbo batch failed: ' + JSON.stringify(turboBatch));
    // Fast HTML5 drag-and-drop still delivers DataTransfer payload.
    check((await act({action:'drag', target:{selector:'#dnd-src'}, to:{selector:'#dnd-dst'}, fast:true})).acted && (await guest('window.dndData')) === 'card-1', 'turbo HTML5 DnD failed');
    // Fast click remains physical: a covering overlay intercepts it (no click-through).
    await guest('window.__ovl = 0; (() => { const d = document.createElement("div"); const r = document.getElementById("go").getBoundingClientRect(); d.id = "ovl"; d.style.cssText = "position:fixed;left:" + r.left + "px;top:" + r.top + "px;width:" + r.width + "px;height:" + r.height + "px;background:red"; d.onclick = () => { window.__ovl = 1; }; document.body.append(d); })()');
    const counterCover0 = await guest('window.counter');
    const coveredFast = await act({action:'click', target:{selector:'#go'}, fast:true});
    check(coveredFast.acted && coveredFast.hit?.tag === 'div' && (await guest('window.counter')) === counterCover0 && (await guest('window.__ovl')) === 1, 'turbo click clicked through overlay: ' + JSON.stringify(coveredFast));
    await guest('document.getElementById("ovl").remove()');
    // waitFor.until: immediate truthy value rides back as result.value.
    const counterU0 = await guest('window.counter');
    const uNow = await act({action:'waitFor', until:'window.counter', timeoutMs:2000});
    check(uNow.acted && uNow.value === counterU0, 'until immediate value wrong: ' + JSON.stringify(uNow));
    // Delayed truthy: in-guest ~8ms polling resolves shortly after the flag flips.
    await guest('window.__u = ""; setTimeout(() => { window.__u = "ready"; }, 150)');
    let tUntil = Date.now();
    const uDelayed = await act({action:'waitFor', until:'window.__u', timeoutMs:3000});
    const untilDelayedMs = Date.now() - tUntil;
    check(uDelayed.acted && uDelayed.value === 'ready', 'until delayed failed: ' + JSON.stringify(uDelayed));
    check(untilDelayedMs >= 100 && untilDelayedMs < 600, 'until delayed poll latency wrong: ' + untilDelayedMs + 'ms');
    // Function form is invoked; promise form is awaited.
    const uFn = await act({action:'waitFor', until:'() => window.counter > 0 && "fn-ok"', timeoutMs:2000});
    check(uFn.acted && uFn.value === 'fn-ok', 'until function form failed: ' + JSON.stringify(uFn));
    const uProm = await act({action:'waitFor', until:'new Promise(r => setTimeout(() => r("prom-ok"), 60))', timeoutMs:2000});
    check(uProm.acted && uProm.value === 'prom-ok', 'until promise form failed: ' + JSON.stringify(uProm));
    // Throwing expression keeps polling and can still succeed; error is not fatal.
    await guest('window.__uc = 0');
    const uRecover = await act({action:'waitFor', until:'(() => { if (window.__uc < 3) { window.__uc++; throw new Error("not yet"); } return "recovered"; })()', timeoutMs:3000});
    check(uRecover.acted && uRecover.value === 'recovered', 'until throw-then-ok failed: ' + JSON.stringify(uRecover));
    // Trailing line comment in the expression must not break the program.
    const uComment = await act({action:'waitFor', until:'window.counter // trailing comment', timeoutMs:2000});
    check(uComment.acted && typeof uComment.value === 'number', 'until trailing-comment expression failed: ' + JSON.stringify(uComment));
    // DOM node value serializes tagged.
    const uNode = await act({action:'waitFor', until:'document.getElementById("go")', timeoutMs:2000});
    check(uNode.acted && uNode.value?.__node === 'button', 'until node value wrong: ' + JSON.stringify(uNode.value));
    // Long string value truncates at ~2000 chars with marker.
    await guest('window.__long = "x".repeat(5000)');
    const uLong = await act({action:'waitFor', until:'window.__long', timeoutMs:2000});
    check(uLong.acted && typeof uLong.value === 'string' && uLong.value.length <= 2100 && uLong.value.includes('[truncated]'), 'until long value not truncated: len=' + String(uLong.value).length);
    // Never-settling promise ends at the in-guest deadline (not the outer reply timeout).
    let tNever = Date.now();
    const uNever = await act({action:'waitFor', until:'new Promise(() => {})', timeoutMs:300});
    const neverMs = Date.now() - tNever;
    check(!uNever.acted && /Timed out after 300ms/.test(uNever.reason || ''), 'until never-settling promise wrong result: ' + JSON.stringify(uNever));
    check(neverMs < 2000, 'until never-settling promise ignored deadline: ' + neverMs + 'ms');
    // Timeout: acted:false with reason; optional:true skips; batch continues/aborts correctly.
    const uTimeout = await act({action:'waitFor', until:'false', timeoutMs:200});
    check(!uTimeout.acted && /Timed out after 200ms/.test(uTimeout.reason || ''), 'until timeout result wrong: ' + JSON.stringify(uTimeout));
    const uOpt = await act({action:'waitFor', until:'false', timeoutMs:150, optional:true});
    check(!uOpt.acted && uOpt.skipped === true, 'until optional skip wrong: ' + JSON.stringify(uOpt));
    const counterU1 = await guest('window.counter');
    const uBatchOk = await act({steps:[{action:'waitFor', until:'false', timeoutMs:150, optional:true}, {action:'click', target:{selector:'#go'}}]});
    check(uBatchOk.ok && (await guest('window.counter')) === counterU1 + 1, 'until optional batch did not continue: ' + JSON.stringify(uBatchOk));
    const uBatchAbort = await act({steps:[{action:'waitFor', until:'false', timeoutMs:150}, {action:'click', target:{selector:'#go'}}]});
    check(uBatchAbort.ok === false && uBatchAbort.failedIndex === 0 && (await guest('window.counter')) === counterU1 + 1, 'until timeout batch did not abort: ' + JSON.stringify(uBatchAbort));
    // until value surfaces in compact batch results.
    const uBatchVal = await act({steps:[{action:'waitFor', until:'"batch-val"', timeoutMs:1000}]});
    check(uBatchVal.ok && uBatchVal.results[0].value === 'batch-val', 'until batch value missing: ' + JSON.stringify(uBatchVal));
    // Turbo validation: non-boolean fast/turbo and malformed until combinations reject.
    for (const bad of [
      {action:'click', target:{selector:'#go'}, fast:'yes'},
      {action:'click', target:{selector:'#go'}, turbo:1},
      {steps:[{action:'click', target:{selector:'#go'}, fast:'x'}]},
      {action:'waitFor', until:''},
      {action:'waitFor', until:42},
      {action:'waitFor', until:'true', target:{selector:'#go'}},
      {action:'waitFor', until:'true', urlContains:'shop'},
      {action:'waitFor', until:'true', gone:true},
      {action:'waitFor', until:'true', enabled:true},
    ]) {
      let rejected = false;
      try { await act(bad); } catch { rejected = true; }
      check(rejected, 'turbo/until validation accepted: ' + JSON.stringify(bad));
    }
    // Invalid modifier rejected.
    let badMod = false;
    try { await act({action:'click', target:{selector:'#go'}, modifiers:['bogus']}); } catch { badMod = true; }
    check(badMod, 'Invalid modifier accepted');
    // Compact batch results omit repeated paneId/via/unchanged url; verbose:true keeps them.
    const cmpBatch = await act({steps:[{action:'click', target:{selector:'#go'}}, {action:'click', target:{selector:'#go'}}]});
    check(cmpBatch.ok && !('paneId' in cmpBatch.results[0]) && !('via' in cmpBatch.results[0]) && !('url' in cmpBatch.results[1]), 'Compact batch did not strip repeated fields: ' + JSON.stringify(cmpBatch.results));
    const vrbBatch = await act({steps:[{action:'click', target:{selector:'#go'}}, {action:'click', target:{selector:'#go'}}], verbose:true});
    check(vrbBatch.results.every(r => r.paneId === entry.id && !!r.url), 'Verbose batch missing paneId/url');
    // Keys and zoom through the request: validation, and Delete can't hide in a combo.
    const refused = async p => { try { const r = await act(p); return r.reason || ''; } catch (e) { return e.message; } };
    check(/percentage 25/.test(await refused({action:'zoom', zoom:5})), 'zoom 5 must be refused');
    check(/destructive/.test(await refused({action:'press', key:'Delete+a'})), 'Delete held in a combo must need a probe');
    check(/modifiers must be/.test(await refused({action:'click', target:{selector:'#cv'}, modifiers:['Delete']})), 'Delete must not be held around a click');
    // Single-step wheel accepts integer steps and ticks alias (splitting dy across ticks) without colliding with batch steps[].
    await guest('window.wheelSum=0;window.wheelCount=0');
    check((await act({action:'wheel', target:{selector:'#cv'}, dy:10, steps:2})).acted && await guest('window.wheelCount') === 2 && await guest('window.wheelSum') === 10, 'Single-step wheel integer steps failed');
    await guest('window.wheelSum=0;window.wheelCount=0');
    check((await act({action:'wheel', target:{selector:'#cv'}, dy:12, ticks:3})).acted && await guest('window.wheelCount') === 3 && await guest('window.wheelSum') === 12, 'Single-step wheel ticks alias failed');
    // Scoped snapshot selector: match, miss (selectorMatched:false), and unmasked invalid selector.
    const scoped = await handleAgentRequest({method:'read', params:{paneId:entry.id, selector:'#mix'}});
    check(scoped.accessible && scoped.controls.length === 3 && scoped.controls.every(c => c.label.startsWith('MixSave')), 'Scoped snapshot failed: ' + JSON.stringify(scoped.controls));
    const missed = await handleAgentRequest({method:'read', params:{paneId:entry.id, selector:'#no-such-scope'}});
    check(missed.accessible && missed.selectorMatched === false && missed.controls.length === 0, 'Missed selector snapshot failed');
    const badSel = await handleAgentRequest({method:'read', params:{paneId:entry.id, selector:'[[invalid'}});
    check(!badSel.accessible && /Invalid snapshot selector/.test(badSel.reason || ''), 'Invalid snapshot selector masked: ' + JSON.stringify(badSel));
    // Screenshot rect & option validation.
    for (const bad of ['yes', {format:'gif'}, {quality:5}, {maxWidth:50}, {rect:{x:-1,y:0,width:10,height:10}}, {rect:{x:0,y:0,width:0,height:10}}, {rect:'bad'}]) {
      let threw = false;
      try { await act({action:'wait', ms:0, screenshot:bad}); } catch { threw = true; }
      check(threw, 'Invalid screenshot option accepted: ' + JSON.stringify(bad));
    }
    const wcId = surface.getWebContentsId();
    const navExisting = await handleAgentRequest({method:'navigate', params:{paneId:chatEntry.id, url:'https://example.com/other'}});
    check(navExisting.via === 'chat-panel' && navExisting.navigated, 'Chat-panel navigate (existing) failed: ' + JSON.stringify(navExisting));
    return { msg: 'PASS: all browser-act DOM, targeting, shadow DOM, forms, batch, and chat-panel checks', wcId };
  })()`);
  console.log(result.msg);
  // Native browser-input unit + real Electron trusted-event checks.
  assert.equal(parseKeySpec('Ctrl++').keyCode, '=');
  assert(parseKeySpec('Ctrl++').mods.has('control'));
  assert.equal(parseKeySpec(' ').keyCode, 'Space');
  assert.throws(() => parseKeySpec('Ctrl+'), /trailing/);
  const guestWc = webContents.fromId(result.wcId);
  // The reused guest may still be finishing the chat-navigate load from the
  // handler scenario, and loadURL on that wc aborts internally on Windows;
  // navigate via the webview element instead and wait for its dom-ready.
  const nativeFixtureUrl = 'data:text/html,' + encodeURIComponent('<input id="i" value="orig" style="position:fixed;left:10px;top:10px;width:160px"><input id="p" type="password" value="sec" style="position:fixed;left:10px;top:50px">');
  await win.webContents.executeJavaScript(`new Promise(res => { const s = document.querySelector('webview'); s.addEventListener('dom-ready', () => res(true), { once: true }); s.src = ${JSON.stringify(nativeFixtureUrl)}; })`);
  await guestWc.executeJavaScript('document.getElementById("i").focus()');
  await runBrowserInput(guestWc, { op: 'type', text: 'fresh', clear: true });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(await guestWc.executeJavaScript('document.getElementById("i").value'), 'fresh');
  await guestWc.executeJavaScript('window._kd=[];const i=document.getElementById("i");i.addEventListener("keydown",e=>window._kd.push(e.key));i.focus();');
  await runBrowserInput(guestWc, { op: 'batch', ops: [{ op: 'sleep', ms: 0 }, { op: 'type', text: 'abc', clear: true, delayMs: 2 }] });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(await guestWc.executeJavaScript('document.getElementById("i").value'), 'abc');
  assert.deepEqual(await guestWc.executeJavaScript('window._kd'), ['a', 'b', 'c']);
  await assert.rejects(() => runBrowserInput(guestWc, { op: 'batch', ops: [] }));
  await assert.rejects(() => runBrowserInput(guestWc, { op: 'batch', ops: Array.from({ length: 251 }, () => ({ op: 'sleep', ms: 0 })) }));
  await assert.rejects(() => runBrowserInput(guestWc, { op: 'batch', ops: [{ op: 'batch', ops: [{ op: 'sleep', ms: 0 }] }] }));
  await guestWc.executeJavaScript('document.getElementById("p").focus()');
  await assert.rejects(() => runBrowserInput(guestWc, { op: 'type', text: 'x' }), /password/i);
  await releaseAll(guestWc);
  // Live cursor telemetry streaming: timed drag, instant drag, multi-drag batch, and silentCursor.
  const timedEvs = [];
  await runBrowserInput(guestWc, { op: 'drag', points: [{ x: 10, y: 10 }, { x: 110, y: 60 }], segments: 5, durationMs: 75, label: 'Drag' }, ev => timedEvs.push(ev));
  assert.equal(timedEvs[0].kind, 'dragStart');
  assert.equal(timedEvs[0].x, 10);
  assert(timedEvs.some(e => e.kind === 'dragMove' && e.x > 10 && e.x < 110), 'Expected intermediate dragMove events: ' + JSON.stringify(timedEvs));
  assert.equal(timedEvs[timedEvs.length - 1].kind, 'dragEnd');
  assert.equal(timedEvs[timedEvs.length - 1].x, 110);
  const instantEvs = [];
  await runBrowserInput(guestWc, { op: 'drag', points: [{ x: 20, y: 20 }, { x: 80, y: 50 }], durationMs: 0, label: 'Drag' }, ev => instantEvs.push(ev));
  assert.equal(instantEvs.length, 1);
  assert.equal(instantEvs[0].kind, 'dragEnd');
  assert.equal(instantEvs[0].instant, true);
  assert.equal(instantEvs[0].pts.length, 2);
  // Compiled drawing default (native): no segments/durationMs -> dense moves.
  await guestWc.executeJavaScript('window._mv=[];document.addEventListener("pointermove",e=>{if(e.buttons)window._mv.push([Math.round(e.clientX),Math.round(e.clientY)])},true);');
  const compiledDragRes = await runBrowserInput(guestWc, { op: 'drag', points: [{ x: 10, y: 180 }, { x: 170, y: 180 }], label: 'Draw' });
  await new Promise(r => setTimeout(r, 30));
  const nativeMoves = await guestWc.executeJavaScript('window._mv');
  // Dense emission is asserted via the stroke echo (platform-independent);
  // the page may coalesce 8ms-paced moves in hidden windows (observed on
  // Windows: only first/last survive), so page-side we assert exact endpoints.
  assert(compiledDragRes.stroke?.count > 10 && compiledDragRes.stroke?.snappedClosed === false && compiledDragRes.stroke?.emittedPoints?.length === compiledDragRes.stroke?.count, `compiled stroke echo missing: ${JSON.stringify(compiledDragRes.stroke)?.slice(0, 200)}`);
  const nativeMoves180 = nativeMoves.filter(([, y]) => y === 180);
  assert(nativeMoves180.length >= 2 && nativeMoves180[0][0] < 20 && nativeMoves180[nativeMoves180.length - 1][0] === 170, `Native compiled drag endpoints wrong: ${JSON.stringify(nativeMoves)}`);
  assert(nativeMoves180.every(([, y]) => y === 180), `Native compiled straight drag wobbled: ${JSON.stringify(nativeMoves)}`);
  // Right-button compiled drag must deliver held-button moves (per-step pacing
  // floor, no deadline bursts), split mouseUp must move first, click holdMs dwells.
  await guestWc.executeJavaScript('window._mv2=[];window._seq=[];window._downT=0;window._upT=0;document.addEventListener("pointermove",e=>{if(e.buttons&2)window._mv2.push([Math.round(e.clientX),Math.round(e.clientY)]); if(e.buttons)window._seq.push("pointermove:"+Math.round(e.clientX))},true);document.addEventListener("pointerdown",e=>{if(e.button===0)window._downT=performance.now()},true);document.addEventListener("pointerup",e=>{if(e.button===0){window._upT=performance.now();window._seq.push("pointerup:"+Math.round(e.clientX))}},true);');
  const rDragRes = await runBrowserInput(guestWc, { op: 'drag', points: [{ x: 10, y: 150 }, { x: 410, y: 150 }], button: 'right', label: 'R-draw' });
  await new Promise(r => setTimeout(r, 150));
  const rMoves = await guestWc.executeJavaScript('window._mv2');
  assert(rDragRes.stroke?.count > 20,`right compiled stroke echo missing: ${JSON.stringify(rDragRes.stroke)?.slice(0, 160)}`);
  // Hidden guest again (about one frame a second): the endpoint, with the button held. bench-browser-use.js counts every move on a visible page.
  assert(rMoves.length >= 1 && rMoves[rMoves.length - 1][0] === 410, `right-drag held moves not delivered (${rMoves.length}): ${JSON.stringify(rMoves.slice(0, 5))}`);
  await runBrowserInput(guestWc, { op: 'batch', ops: [{ op: 'mouseDown', x: 10, y: 160, button: 'left', label: 'd' }, { op: 'move', x: 60, y: 160, segments: 2, durationMs: 20, label: 'm' }, { op: 'mouseUp', x: 170, y: 160, button: 'left', label: 'u' }] });
  await new Promise(r => setTimeout(r, 120));
  const seq = await guestWc.executeJavaScript('window._seq.join(" ")');
  assert(seq.indexOf('pointermove:170') >= 0 && seq.indexOf('pointermove:170') < seq.indexOf('pointerup:170'), 'split mouseUp must move to release point first: ' + seq);
  await guestWc.executeJavaScript('window._downT = 0; window._upT = 0;');
  const holdRes = await runBrowserInput(guestWc, { op: 'click', x: 30, y: 160, holdMs: 150, label: 'hold' });
  await new Promise(r => setTimeout(r, 80));
  const holdDiffNative = await guestWc.executeJavaScript('window._downT && window._upT ? Math.round(window._upT - window._downT) : -1');
  assert(holdRes.ok && holdDiffNative >= 100, `native click holdMs dwell missing: ${holdDiffNative}ms`);
  // Turbo native ops: fast skips pacing/compilation/dwells; non-fast preserves them.
  const fastMoveT0 = Date.now();
  await runBrowserInput(guestWc, { op: 'move', x: 200, y: 180, segments: 100, durationMs: 2000, fast: true, label: 'fast move' });
  const fastMoveMs = Date.now() - fastMoveT0;
  assert(fastMoveMs < 400, `native turbo move still paced: ${fastMoveMs}ms`);
  const normMoveT0 = Date.now();
  await runBrowserInput(guestWc, { op: 'move', x: 60, y: 180, segments: 5, durationMs: 120, label: 'normal move' });
  assert(Date.now() - normMoveT0 >= 80, `native normal move lost pacing: ${Date.now() - normMoveT0}ms`);
  const fastDragT0 = Date.now();
  const fastDragRes = await runBrowserInput(guestWc, { op: 'drag', points: [{ x: 10, y: 180 }, { x: 170, y: 180 }], segments: 50, durationMs: 2000, fast: true, label: 'fast drag' });
  const fastDragMs = Date.now() - fastDragT0;
  assert(fastDragRes.stroke?.fast === true && fastDragRes.stroke?.segments === 1 && fastDragRes.stroke?.legacy === true, `native turbo drag stroke echo wrong: ${JSON.stringify(fastDragRes.stroke)}`);
  assert(fastDragMs < 400, `native turbo drag still paced: ${fastDragMs}ms`);
  await guestWc.executeJavaScript('document.body.insertAdjacentHTML("beforeend","<div style=\\"height:3000px\\">tall</div>");window._fw=[];document.addEventListener("wheel",e=>window._fw.push(Math.round(e.deltaY)),{passive:true});1');
  guestWc.focus(); // an unfocused guest drops wheel events entirely (pre-existing, both paths)
  await runBrowserInput(guestWc, { op: 'wheel', x: 30, y: 180, dy: 300, steps: 3, fast: true, label: 'fast wheel' });
  let fastWheelDeltas = [];
  const pollWheel = async () => {
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 50));
      fastWheelDeltas = await guestWc.executeJavaScript('window._fw');
      if (Math.abs(fastWheelDeltas.reduce((a, b) => a + b, 0)) === 300) return true;
    }
    return false;
  };
  // Hidden-window wheel delivery is occasionally dropped entirely (both paths,
  // verified by isolated probes); retry the op once before declaring delta lost.
  if (!await pollWheel()) {
    await guestWc.executeJavaScript('window._fw = []; window.scrollTo(0, 0)');
    guestWc.focus();
    await runBrowserInput(guestWc, { op: 'wheel', x: 30, y: 180, dy: 300, steps: 3, fast: true, label: 'fast wheel retry' });
    await pollWheel();
  }
  // Same-tick turbo ticks may coalesce into fewer DOM wheel events; the total delta must survive.
  const wheelDiag = await guestWc.executeJavaScript('JSON.stringify({h: document.documentElement.scrollHeight, y: scrollY, focus: document.hasFocus(), at: document.elementFromPoint(30, 180)?.tagName})');
  assert(Math.abs(fastWheelDeltas.reduce((a, b) => a + b, 0)) === 300 && fastWheelDeltas.length >= 1, `native turbo wheel delta lost: ${JSON.stringify(fastWheelDeltas)} diag=${wheelDiag}`);
  await guestWc.executeJavaScript('window._fk=[];document.addEventListener("keydown",e=>{if(e.key==="a")window._fk.push(e.key)});document.getElementById("i").focus()');
  await runBrowserInput(guestWc, { op: 'press', key: 'a', repeat: 3, fast: true, label: 'fast press' });
  // Input and scripts reach the page on different channels: wait for the keys, then count.
  await guestWc.executeJavaScript('new Promise(r => { const end = Date.now() + 2000; (function poll() { window._fk.length >= 3 || Date.now() > end ? setTimeout(r, 50) : setTimeout(poll, 10); })(); })');
  assert.equal((await guestWc.executeJavaScript('window._fk.length')), 3, 'native turbo press repeat must still fire every repeat');
  await guestWc.executeJavaScript('document.getElementById("i").focus()');
  const fastTypeT0 = Date.now();
  await runBrowserInput(guestWc, { op: 'type', text: 'turbo', clear: true, delayMs: 40, fast: true });
  const fastTypeMs = Date.now() - fastTypeT0;
  await new Promise(r => setTimeout(r, 30));
  assert.equal(await guestWc.executeJavaScript('document.getElementById("i").value'), 'turbo');
  assert(fastTypeMs < 200, `native turbo type still honored delayMs/clear dwells: ${fastTypeMs}ms`);
  await guestWc.executeJavaScript('document.getElementById("i").focus()');
  const normTypeT0 = Date.now();
  await runBrowserInput(guestWc, { op: 'type', text: 'slowpoke', clear: true, delayMs: 40 });
  const normTypeMs = Date.now() - normTypeT0;
  await new Promise(r => setTimeout(r, 30));
  assert.equal(await guestWc.executeJavaScript('document.getElementById("i").value'), 'slowpoke');
  assert(normTypeMs >= 250, `native normal type lost delayMs pacing: ${normTypeMs}ms`);
  const batchEvs = [];
  await runBrowserInput(guestWc, { op: 'batch', ops: [
    { op: 'click', x: 15, y: 15, label: 'Click' },
    { op: 'drag', points: [{ x: 10, y: 20 }, { x: 60, y: 20 }], segments: 3, durationMs: 45, label: 'Drag 1' },
    { op: 'drag', points: [{ x: 10, y: 40 }, { x: 90, y: 40 }], segments: 3, durationMs: 45, label: 'Drag 2' },
    { op: 'press', key: 'r', label: 'Press r' },
    { op: 'click', x: 5, y: 5, silentCursor: true },
  ] }, ev => batchEvs.push(ev));
  assert.equal(batchEvs[0].kind, 'click');
  assert.equal(batchEvs.filter(e => e.kind === 'dragStart').length, 2);
  assert.equal(batchEvs.filter(e => e.kind === 'dragEnd').length, 2);
  assert.equal(batchEvs[batchEvs.length - 1].kind, 'key');
  assert.equal(batchEvs.filter(e => e.kind === 'click').length, 1, 'silentCursor click should not emit');
  // Keys held together, ordinary keys held around a mouse action, and page zoom.
  assert.deepEqual(parseKeySpec('Ctrl+w+d').held.map(k => k.keyCode), ['w']);
  assert.deepEqual(parseKeySpec('Space+Home+F2').held.map(k => k.keyCode), ['Space', 'Home']);
  assert.deepEqual([...parseKeySpec('w+Shift').mods], ['shift']);
  assert.throws(() => parseKeySpec('Contrl+a'), /Unknown key "Contrl"/);
  await guestWc.executeJavaScript('document.activeElement?.blur();window._hk=[];for(const t of ["keydown","keyup","mousedown","mouseup"])document.addEventListener(t,e=>window._hk.push(t+(e.code||"")),true);1');
  const heldLog = n => guestWc.executeJavaScript(`new Promise(r=>{const end=Date.now()+3000;(function poll(){window._hk.length>=${n}||Date.now()>end?r(window._hk.splice(0).join(" ")):setTimeout(poll,10)})()})`);
  await runBrowserInput(guestWc, { op: 'press', key: 'w+d', holdMs: 20 });
  assert.equal(await heldLog(4), 'keydownKeyW keydownKeyD keyupKeyD keyupKeyW');
  await runBrowserInput(guestWc, { op: 'drag', points: [{ x: 10, y: 20 }, { x: 60, y: 20 }], fast: true, modifiers: ['Space'] });
  assert.equal(await heldLog(4), 'keydownSpace mousedown mouseup keyupSpace');
  const fullWidth = await guestWc.executeJavaScript('innerWidth');
  const zoomedTo = await runBrowserInput(guestWc, { op: 'zoom', zoom: 200 });
  assert.equal(Math.round(zoomedTo.zoom * 100), 200);
  assert(Math.abs(await guestWc.executeJavaScript('innerWidth') - fullWidth / 2) <= 1, 'page zoom must be laid out when the op returns');
  await runBrowserInput(guestWc, { op: 'zoom', zoom: 'reset' });
  // Real attachAgentCursor: live drag tracking + immediate turn-end force hide.
  const cursorStart = source.indexOf('  function attachAgentCursor(');
  const cursorSrc = source.slice(cursorStart, source.indexOf('\n  // The chat pane\'s open right-panel browser page', cursorStart));
  const barCss = fs.readFileSync(path.join(root, 'workspace.css'), 'utf8').split('\n').filter(l => l.includes('.browser-agent-bar')).join('\n');
  const cursorCheck = await win.webContents.executeJavaScript(`(async () => {
    let agentCursorLayerSeq = 0;
    const activeAgentCursorHosts = new Set();
    ${cursorSrc}
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:300px';
    document.body.append(box);
    const host = {};
    attachAgentCursor(box, host);
    const layer = box.querySelector('.browser-agent-layer');
    const cur = box.querySelector('.browser-agent-cursor');
    const core = box.querySelector('.browser-agent-trail-core');
    host._liveAgentCursor({ kind: 'dragStart', x: 20, y: 30, zoom: 1, label: 'Draw' });
    if (layer.hidden || !layer.classList.contains('show')) throw new Error('Layer not visible on dragStart');
    if (!cur.classList.contains('is-pressed')) throw new Error('Cursor not pressed on dragStart');
    if (!cur.style.transform.includes('20px, 30px')) throw new Error('Wrong start pos: ' + cur.style.transform);
    host._liveAgentCursor({ kind: 'dragMove', x: 100, y: 80, zoom: 1, pts: [{ x: 60, y: 55 }, { x: 100, y: 80 }] });
    // Spring integrator: cursor glides through intermediate positions (no
    // teleport) and settles exactly on the streamed point.
    const posOf = () => { const m = cur.style.transform.match(/translate3d\\((-?[\\d.]+)px,\\s*(-?[\\d.]+)px/); return m ? [+m[1], +m[2]] : null; };
    const glideSamples = [];
    for (let i = 0; i < 18; i++) {
      await new Promise(r => setTimeout(r, 50));
      const pp = posOf();
      if (pp) glideSamples.push(pp);
      const last = glideSamples[glideSamples.length - 1];
      if (last && Math.hypot(last[0] - 100, last[1] - 80) < 0.4) break;
    }
    const glideEnd = glideSamples[glideSamples.length - 1];
    if (!glideEnd || Math.hypot(glideEnd[0] - 100, glideEnd[1] - 80) > 2) throw new Error('Cursor did not settle on dragMove point: ' + JSON.stringify(glideEnd) + ' samples=' + JSON.stringify(glideSamples));
    const distinctGlide = new Set(glideSamples.map(p => p.map(v => Math.round(v)).join(',')));
    if (distinctGlide.size < 4) throw new Error('Cursor teleported instead of gliding: ' + JSON.stringify(glideSamples));
    for (let i = 1; i < glideSamples.length; i++) {
      if (glideSamples[i][0] < glideSamples[i - 1][0] - 0.6) throw new Error('Glide x not monotonic: ' + JSON.stringify(glideSamples));
    }
    if (!core.getAttribute('d').includes('100.0 80.0')) throw new Error('Trail missing dragMove point: ' + core.getAttribute('d'));
    host._liveAgentCursor({ kind: 'dragEnd', x: 180, y: 120, zoom: 1, pts: [{ x: 180, y: 120 }], label: 'Draw' });
    if (cur.classList.contains('is-pressed')) throw new Error('Cursor stuck pressed after dragEnd');
    for (let i = 0; i < 18; i++) {
      await new Promise(r => setTimeout(r, 50));
      const pp = posOf();
      if (pp && Math.hypot(pp[0] - 180, pp[1] - 120) < 0.4) break;
    }
    const endPos = posOf();
    if (!endPos || Math.hypot(endPos[0] - 180, endPos[1] - 120) > 2) throw new Error('Wrong end pos: ' + JSON.stringify(endPos));
    if (!core.getAttribute('d').includes('180.0 120.0')) throw new Error('Trail missing dragEnd point: ' + core.getAttribute('d'));
    // Agent lock: busy shows the lock bar (blocking); Take control latches takeover and
    // swaps to the pill; Hand back restores the lock; busy=false between act calls
    // keeps it (workflow persists first step -> finish); finish/force-hide clears it.
    host._setAgentBusy(true);
    const lockEl = box.querySelector('.browser-agent-lock');
    if (!lockEl || lockEl.hidden) throw new Error('Agent lock not shown while busy');
    if (!lockEl.classList.contains('is-blocking')) throw new Error('Agent lock not blocking while busy');
    if (!box.classList.contains('tv-agent-host')) throw new Error('container not marked tv-agent-host');
    lockEl.querySelector('.tv-take-btn').click();
    if (!host._tvTakeover) throw new Error('Take control did not latch takeover');
    if (!lockEl.hidden) throw new Error('Lock still visible after takeover');
    const takeoverEl = box.querySelector('.browser-agent-takeover');
    if (!takeoverEl || takeoverEl.hidden) throw new Error('Takeover pill not shown');
    takeoverEl.querySelector('.browser-agent-lock-btn').click();
    if (host._tvTakeover) throw new Error('Hand back did not clear takeover');
    if (lockEl.hidden) throw new Error('Lock not restored after hand back');
    host._setAgentBusy(false);
    if (lockEl.hidden) throw new Error('Lock disappeared between workflow steps (busy=false)');
    if (!lockEl.classList.contains('is-blocking')) throw new Error('Lock not blocking between workflow steps');
    if (!host._tvAgentWorkflow || host._tvAgentExecuting) throw new Error('Workflow/executing flags wrong between steps');
    // Hover-gated bar: hidden and inert while the pointer is away, faded in over the page.
    const barStyle = document.createElement('style');
    if (!${JSON.stringify(barCss)}.includes('transition:opacity 160ms ease-out')) throw new Error('Agent bar fade transition missing from workspace.css');
    barStyle.textContent = ${JSON.stringify(barCss)} + '.browser-agent-bar{transition:none !important}'; // transitions do not advance in this hidden fixture window
    document.head.append(barStyle);
    box.style.left = '480px'; box.style.top = '180px';
    const agentBar = lockEl.querySelector('.browser-agent-bar');
    const agentBarState = () => { const s = getComputedStyle(agentBar); return s.opacity + '/' + s.visibility + '/' + s.pointerEvents; };
    const hoverAt = async (x, y) => { document.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y })); await new Promise(r => setTimeout(r, 350)); };
    const br = box.getBoundingClientRect();
    await hoverAt(Math.max(0, br.left - 40), Math.max(0, br.top - 40));
    if (box.classList.contains('tv-agent-hover')) throw new Error('Agent hover class stuck on outside the page');
    if (agentBarState() !== '0/hidden/none') throw new Error('Agent bar not hidden away from the page: ' + agentBarState() + ' hover=' + box.matches(':hover') + ' barFocus=' + agentBar.matches(':focus-within'));
    await hoverAt(br.left + br.width / 2, br.top + br.height / 2);
    if (!box.classList.contains('tv-agent-hover')) throw new Error('Agent hover class missing over the page');
    if (agentBarState() !== '1/visible/auto') throw new Error('Agent bar not shown over the page: ' + agentBarState());
    await hoverAt(Math.max(0, br.left - 40), Math.max(0, br.top - 40));
    if (box.classList.contains('tv-agent-hover')) throw new Error('Agent hover class stuck after leaving the page');
    if (agentBarState() !== '0/hidden/none') throw new Error('Agent bar did not fade away: ' + agentBarState());
    host._hideAgentCursor(true, { force: true });
    if (!lockEl.hidden) throw new Error('Lock still visible after workflow finish');
    if (host._tvAgentWorkflow) throw new Error('Workflow flag stuck after finish');
    // Start a rAF animation then immediately force-hide (turn end): must stay hidden forever.
    host._animateAgentCursor({ x: 300, y: 200, viewport: { w: 400, h: 300 }, label: 'Click', durationMs: 300 });
    host._hideAgentCursor(true, { force: true });
    if (layer.classList.contains('show')) throw new Error('Layer still has .show after force hide');
    await new Promise(r => setTimeout(r, 180));
    if (!layer.hidden || layer.classList.contains('show') || activeAgentCursorHosts.has(host)) {
      throw new Error('Cursor did not stay hidden after force hide');
    }
    // The companion card: "step\\nreason", always inside the page, never under the corner bar.
    const card = box.querySelector('.browser-agent-card'), txt = () => [...card.children].slice(1).map(e => e.textContent).join('|');
    const cardCss = document.createElement('style');
    cardCss.textContent = '.browser-agent-layer,.browser-agent-lock{position:absolute;inset:0}.browser-agent-cursor{position:absolute;left:0;top:0;width:0}.browser-agent-card{position:absolute;left:0;top:0;width:200px;height:60px}.browser-agent-bar{position:absolute;right:12px;bottom:12px;width:150px;height:36px}[data-agent-bar=left] .browser-agent-bar{right:auto;left:12px}[data-agent-bar=top] .browser-agent-bar{bottom:auto;top:12px}[hidden]{display:none}';
    document.head.append(cardCss);
    for (const width of [380, 900]) {
      box.style.width = width + 'px';
      host._setAgentBusy(true);
      for (const x of [5, width / 2, width - 5]) for (const y of [5, 150, 295]) {
        host._liveAgentCursor({ kind: 'dragStart', x, y, zoom: 1, label: 'Click Search\\nBoth cities are set.' });
        const b = box.getBoundingClientRect(), c = card.getBoundingClientRect(), q = box.querySelector('.browser-agent-bar').getBoundingClientRect();
        const at = width + ':' + x + ',' + y;
        if (c.left < b.left || c.right > b.right || c.top < b.top || c.bottom > b.bottom) throw new Error('Card left the page at ' + at);
        if (c.left < q.right && c.right > q.left && c.top < q.bottom && c.bottom > q.top) throw new Error('Card under the control bar at ' + at);
      }
      if (txt() !== 'Click Search|Both cities are set.') throw new Error('Card text: ' + txt());
      host._hideAgentCursor(true, { force: true });
    }
    // Failure, then finish: the card stays to say how it ended, but the page is free at once.
    host._setAgentBusy(true);
    host._liveAgentCursor({ kind: 'click', x: 50, y: 50, zoom: 1, label: 'Click Book' });
    if (txt() !== 'Click Book|') throw new Error('An earlier reason stuck: ' + txt());
    host._agentStepFailed('Click Book\\nwhy', 'A banner covers it');
    if (txt() !== 'Couldn’t click Book|A banner covers it') throw new Error('Failure card: ' + txt());
    host._setAgentBusy(false);
    host._hideAgentCursor(true, { done: { summary: 'Found 4 trains.' } });
    if (txt() !== 'Done|Found 4 trains.' || layer.hidden) throw new Error('Done card: ' + txt());
    if (!lockEl.hidden || host._tvAgentWorkflow) throw new Error('Page still locked while the done card shows');
    host._hideAgentCursor(true, { force: true });
    if (layer.classList.contains('show')) throw new Error('Turn end did not take the done card away');
    cardCss.remove();
    return 'PASS: live drag cursor tracking and turn-end force hide';
  })()`);
  console.log(cursorCheck);
  console.log('PASS: native browser-input parseKeySpec, clear-type, live cursor events, and password guard');
  clearTimeout(timer); win.destroy(); app.quit();
}).catch(error => { console.error(error); win?.destroy(); app.exit(1); });
