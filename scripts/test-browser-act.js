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
const { app, BrowserWindow } = require('electron');
const snapshot = require('../browser-snapshot');
const actOnBrowserPage = require('../browser-act');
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
    + '<input aria-label="Search" value=""><input type="password" aria-label="Password" value="secret">'
    + '<button id="go">Go</button><a href="https://example.com/next">Next</a>'
    + '<div style="height:2400px">tall page</div>'
    + '<script>window.counter=0;document.getElementById("go").addEventListener("click",e=>{window.counter++;e.target.textContent="Went "+window.counter;});'
    + 'document.addEventListener("keydown",e=>{window.lastKey=e.key;});</script>';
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
      _agentCursorPulse: kind => { entry._pulse = kind; }, _hideAgentCursor: () => { entry._hideCalls++; } };
    surface.className = 'browser-surface';
    // Chat pane with a merged right-panel browser page, backed by the same real webview.
    const panelPage = { _webReady:true, _aim:null, _pulse:null, _hideCalls:0,
      _animateAgentCursor: aim => { panelPage._aim = aim; return Promise.resolve(true); },
      _agentCursorPulse: kind => { panelPage._pulse = kind; }, _hideAgentCursor: () => { panelPage._hideCalls++; },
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
    // Navigate with a panel page already open loads into its webview (last: moves the guest).
    const navExisting = await handleAgentRequest({method:'navigate', params:{paneId:chatEntry.id, url:'https://example.com/other'}});
    check(navExisting.via === 'chat-panel' && navExisting.navigated, 'Chat-panel navigate (existing) failed: ' + JSON.stringify(navExisting));
    return 'PASS: click/text, type/label+ref, password refusal, hover, stale ref, scroll, press, wait, terminal rejection, cursor aim, chat-panel list/read/act/navigate';
  })()`);
  console.log(result);
  clearTimeout(timer); win.destroy(); app.quit();
}).catch(error => { console.error(error); win?.destroy(); app.exit(1); });
