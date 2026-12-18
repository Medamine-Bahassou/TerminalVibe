#!/usr/bin/env node
// Isolated real Electron guests: no user tabs, sessions, or network requests.
const fs = require('fs');
const path = require('path');
if (!process.versions.electron) {
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], {
    stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' }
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
const timer = setTimeout(() => { console.error('Browser act test timed out'); app.exit(1); }, 30000);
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
    const panelPage = { _webReady:true, _aim:null, _pulse:null, _hideCalls:0,
      _animateAgentCursor: aim => { panelPage._aim = aim; return Promise.resolve(true); },
      _agentCursorPulse: kind => { panelPage._pulse = kind; }, _hideAgentCursor: () => { panelPage._hideCalls++; },
      _agentAnnotate: spec => { panelPage._note = spec; return true; }, _clearAgentAnnotations: () => { panelPage._cleared = (panelPage._cleared || 0) + 1; },
      querySelector: sel => sel.includes('webview') ? surface : sel.includes('cfp-web-url') ? {value:''} : sel.includes('cfp-web-body') ? document.body : null };
    const chatEntry = { id:'chat', type:'terminal', threadHistory:true, _panelPage:panelPage, _opened:null };
    const workspace = {id:'workspace', terminals:[entry, chatEntry]}, workspaces = [workspace];
    const findTermById = id => id === entry.id ? {term:entry, ws:workspace} : id === chatEntry.id ? {term:chatEntry, ws:workspace} : null;
    const getWorkspaceTerminals = ws => ws.terminals;
    const activateWorkspace = () => {}; const activateTerminal = () => {}; const activateChatPanelTab = () => {};
    const chatPanelWebPage = t => t._panelPage || null;
    const chatPanelWebUrl = t => t._panelPage ? 'https://example.com/shop' : null;
    const openChatBrowserPanel = (t, url) => { t._opened = url; t._panelPage = panelPage; return panelPage; };
    const serializeLayout = () => null; const findGroupContainingTerm = () => null;
    const activeWsId = 'workspace'; const findWs = id => workspaces.find(w => w.id === id); const SPLIT_MIN_PX = 200; const saveState = () => {};
    ${handler}
    const act = params => handleAgentRequest({method:'act', params:{paneId:entry.id, ...params}});
    const read = () => handleAgentRequest({method:'read', params:{paneId:entry.id}});
    const guest = code => surface.executeJavaScript(code);

    const snap = await read();
    check(snap.accessible, 'Cannot read fixture page');
    check(snap.controls[0].ref === 'c0' && snap.links[0].ref === 'l0', 'Snapshot refs missing: ' + JSON.stringify({c:snap.controls[0]?.ref,l:snap.links[0]?.ref}));

    // Click by visible text: guest counter moves, cursor dove to the button.
    const click = await act({action:'click', target:{text:'Go'}});
    check(click.acted, 'Click by text failed: ' + JSON.stringify(click));
    check(entry._pulse === 'click', 'Cursor pulse not fired for click');
    check(entry._aim && entry._aim.viewport && entry._aim.label === 'Click' && entry._aim.rect && entry._aim.rect.width > 0, 'Cursor did not aim at the button: ' + JSON.stringify(entry._aim));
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
    const chatAct = params => handleAgentRequest({method:'act', params:{paneId:chatEntry.id, ...params}});
    const listed = await handleAgentRequest({method:'list', params:{}});
    const chatDesc = listed.workspaces[0].panes.find(p => p.id === chatEntry.id);
    check(chatDesc.panelBrowser?.url === 'https://example.com/shop', 'list does not expose panelBrowser: ' + JSON.stringify(chatDesc));
    const chatSnap = await handleAgentRequest({method:'read', params:{paneId:chatEntry.id, maxChars:200}});
    check(chatSnap.accessible && chatSnap.via === 'chat-panel' && chatSnap.controls[0].ref === 'c0', 'Chat-panel read failed: ' + JSON.stringify(chatSnap).slice(0, 200));
    const chatClick = await chatAct({action:'click', target:{selector:'#go'}});
    check(chatClick.acted && chatClick.via === 'chat-panel', 'Chat-panel click failed: ' + JSON.stringify(chatClick));
    check(panelPage._pulse === 'click' && panelPage._aim && panelPage._aim.label === 'Click', 'Panel cursor did not dive');
    check(panelPage._hideCalls === 0, 'Panel cursor hid between workflow steps');
    check(await guest('window.counter') === 2, 'Panel click did not reach the page');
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
    const resolved = await guest('(async () => { const f = ' + actOnBrowserPage.toString() + '; return f(document, {action:"click", phase:"resolve", target:{text:"Went"}}); })()');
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
    await act({action:'press', key:'Backspace'});
    await act({action:'type', text:'Z'});
    check(await guest('document.querySelector("input").value') === 'abZ', 'DOM Shift+ArrowLeft/caret insert failed: ' + await guest('document.querySelector("input").value'));
    // waitFor enabled:true.
    await guest('setTimeout(()=>document.getElementById("dis-btn").disabled=false, 40)');
    check((await act({action:'waitFor', target:{selector:'#dis-btn'}, enabled:true, timeoutMs:2000})).acted, 'waitFor enabled failed');
    // Invalid modifier rejected.
    let badMod = false;
    try { await act({action:'click', target:{selector:'#go'}, modifiers:['bogus']}); } catch { badMod = true; }
    check(badMod, 'Invalid modifier accepted');
    // Compact batch results omit repeated paneId/via/unchanged url; verbose:true keeps them.
    const cmpBatch = await act({steps:[{action:'click', target:{selector:'#go'}}, {action:'click', target:{selector:'#go'}}]});
    check(cmpBatch.ok && !('paneId' in cmpBatch.results[0]) && !('via' in cmpBatch.results[0]) && !('url' in cmpBatch.results[1]), 'Compact batch did not strip repeated fields: ' + JSON.stringify(cmpBatch.results));
    const vrbBatch = await act({steps:[{action:'click', target:{selector:'#go'}}, {action:'click', target:{selector:'#go'}}], verbose:true});
    check(vrbBatch.results.every(r => r.paneId === entry.id && !!r.url), 'Verbose batch missing paneId/url');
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
  await guestWc.loadURL('data:text/html,' + encodeURIComponent('<input id="i" value="orig" style="position:fixed;left:10px;top:10px;width:160px"><input id="p" type="password" value="sec" style="position:fixed;left:10px;top:50px">'));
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
  // Real attachAgentCursor: live drag tracking + immediate turn-end force hide.
  const cursorStart = source.indexOf('  function attachAgentCursor(');
  const cursorSrc = source.slice(cursorStart, source.indexOf('\n  // The chat pane\'s open right-panel browser page', cursorStart));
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
    if (!cur.style.transform.includes('100px, 80px')) throw new Error('Cursor did not follow dragMove: ' + cur.style.transform);
    if (!core.getAttribute('d').includes('100.0 80.0')) throw new Error('Trail missing dragMove point: ' + core.getAttribute('d'));
    host._liveAgentCursor({ kind: 'dragEnd', x: 180, y: 120, zoom: 1, pts: [{ x: 180, y: 120 }], label: 'Draw' });
    if (cur.classList.contains('is-pressed')) throw new Error('Cursor stuck pressed after dragEnd');
    if (!cur.style.transform.includes('180px, 120px')) throw new Error('Wrong end pos: ' + cur.style.transform);
    // Start a rAF animation then immediately force-hide (turn end): must stay hidden forever.
    host._animateAgentCursor({ x: 300, y: 200, viewport: { w: 400, h: 300 }, label: 'Click', durationMs: 300 });
    host._hideAgentCursor(true, { force: true });
    if (layer.classList.contains('show')) throw new Error('Layer still has .show after force hide');
    await new Promise(r => setTimeout(r, 180));
    if (!layer.hidden || layer.classList.contains('show') || activeAgentCursorHosts.has(host)) {
      throw new Error('Cursor did not stay hidden after force hide');
    }
    return 'PASS: live drag cursor tracking and turn-end force hide';
  })()`);
  console.log(cursorCheck);
  console.log('PASS: native browser-input parseKeySpec, clear-type, live cursor events, and password guard');
  clearTimeout(timer); win.destroy(); app.quit();
}).catch(error => { console.error(error); win?.destroy(); app.exit(1); });
