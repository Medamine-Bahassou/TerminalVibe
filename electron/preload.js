const { contextBridge, ipcRenderer, webFrame, webUtils } = require('electron');

let spellingTarget;
function chatSpellingAt(x, y, keyboard) {
  spellingTarget = undefined;
  const editor = document.getElementById('sbr-thread-input-links');
  const selection = window.getSelection();
  const caret = keyboard ? (selection.rangeCount ? selection.getRangeAt(0) : null) : document.caretRangeFromPoint(x, y);
  const node = caret?.startContainer;
  if (!editor?.isContentEditable || !node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return null;
  if (node.parentElement.closest('[contenteditable="false"], .md-code, .md-code-block, .md-url, .md-mark')) return null;
  for (const match of node.data.matchAll(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu)) {
    const word = match[0], end = match.index + word.length;
    if (caret.startOffset < match.index || caret.startOffset > end || !webFrame.isWordMisspelled(word)) continue;
    const range = document.createRange();
    range.setStart(node, match.index);
    range.setEnd(node, end);
    if (!keyboard && ![...range.getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) continue;
    spellingTarget = { editor, range, word };
    return { word, suggestions: webFrame.getWordSuggestions(word) };
  }
  return null;
}

contextBridge.exposeInMainWorld('electronAPI', {
  platform: process.platform,
  chatSpellingAt,
  replaceChatSpelling: replacement => {
    const target = spellingTarget;
    spellingTarget = undefined;
    if (!target?.editor.isContentEditable || !target.editor.contains(target.range.startContainer)
        || target.range.toString() !== target.word) return false;
    target.editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(target.range);
    return document.execCommand('insertText', false, replacement);
  },
  listSkills: () => ipcRenderer.invoke('skills:list'),
  setSkillEnabled: (id, enabled) => ipcRenderer.invoke('skills:set-enabled', id, enabled),
  listRunningServers: () => ipcRenderer.invoke('servers:list'),
  chatBgProcs: (id, working) => ipcRenderer.invoke('chat:bg-procs', id, !!working),
  chatBusyElsewhere: (id, sessionIds) => ipcRenderer.invoke('chat:busy-elsewhere', id, sessionIds),
  chatRuns: id => ipcRenderer.invoke('chat:runs', id),
  chatRunStop: (id, run) => ipcRenderer.invoke('chat:run-stop', id, run),
  chatBgStop: (id, pid) => ipcRenderer.invoke('chat:bg-stop', id, pid),
  killRunningServer: (pid, port) => ipcRenderer.invoke('servers:kill', { pid, port }),
  listTasks: () => ipcRenderer.invoke('tasks:list'),
  endTask: (key) => ipcRenderer.invoke('tasks:end', key),
  onAgentRequest: (cb) => {
    const listener = async (_event, request) => {
      try { ipcRenderer.send('agent:result', { id: request.id, result: await cb(request) }); }
      catch (err) { ipcRenderer.send('agent:result', { id: request.id, error: err.message }); }
    };
    ipcRenderer.on('agent:request', listener);
    return () => ipcRenderer.removeListener('agent:request', listener);
  },
  onSecretRequest: (cb) => {
    const listener = (_event, request) => cb(request);
    ipcRenderer.on('secret:request', listener);
    return () => ipcRenderer.removeListener('secret:request', listener);
  },
  resolveSecretRequest: (payload) => ipcRenderer.send('secret:resolve', payload),

  // External links
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  showInFolder: (file) => ipcRenderer.invoke('shell:show-in-folder', file),
  pathKind: (file) => ipcRenderer.invoke('fs:path-kind', file),
  listDir: (dir) => ipcRenderer.invoke('fs:list-dir', dir),
  gitStatus: (cwd) => ipcRenderer.invoke('git:status', cwd),
  renamePath: (file, name) => ipcRenderer.invoke('fs:rename', file, name),
  createPath: (dir, name, isDir) => ipcRenderer.invoke('fs:create', dir, name, !!isDir),
  trashPath: (file) => ipcRenderer.invoke('fs:trash', file),
  openInVSCode: (target) => ipcRenderer.invoke('shell:open-in-vscode', target),
  agentSettings: (id, harness) => ipcRenderer.invoke('terminal:agent-settings', id, harness),
  chatFiles: (cwd) => ipcRenderer.invoke('chat:files', cwd),
  chatCommands: (harness, cwd) => ipcRenderer.invoke('chat:commands', harness, cwd),

  // Clipboard
  popupContextMenu: (template) => ipcRenderer.invoke('context-menu:popup', template),
  clipboardWrite: (text) => ipcRenderer.invoke('clipboard:write-text', text),
  clipboardRead: () => ipcRenderer.invoke('clipboard:read-text'),
  clipboardPasteImage: () => ipcRenderer.invoke('clipboard:paste-image'),

  // Drag & drop: real disk path of a dropped File ('' when it has none,
  // e.g. an image dragged out of a web page), else save its bytes to temp.
  getPathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
  saveTempFile: (name, bytes) => ipcRenderer.invoke('file:save-temp', name, bytes),

  // Local file path resolution
  resolveLocalPath: (p) => ipcRenderer.invoke('file:resolve', p),
  selectDirectory: (defaultPath) => ipcRenderer.invoke('dialog:openDirectory', defaultPath),
  listShells: () => ipcRenderer.invoke('shell:list'),
  sshHosts: () => ipcRenderer.invoke('ssh:hosts'),
  mobilePairing: () => ipcRenderer.invoke('mobile:pairing'),
  mobileNewToken: () => ipcRenderer.invoke('mobile:new-token'),
  mobileFirewall: () => ipcRenderer.invoke('mobile:firewall'),
  mobileAllowFirewall: () => ipcRenderer.invoke('mobile:allow-firewall'),
  saveSshHost: (host, oldName) => ipcRenderer.invoke('ssh:save-host', host, oldName),
  removeSshHost: (name) => ipcRenderer.invoke('ssh:remove-host', name),
  testSshHost: (name) => ipcRenderer.invoke('ssh:test-host', name),
  setDefaultShell: (id) => ipcRenderer.send('shell:set-default', id),
  setLowMem: (on) => ipcRenderer.send('lowmem:set', !!on),
  trimMemory: () => ipcRenderer.send('memory:trim'),

  // Native PTY (node-pty runs in the main process)
  terminalCreate: (o) => ipcRenderer.invoke('terminal:create', o),
  terminalScrollback: (lines) => ipcRenderer.send('terminal:scrollback', lines),
  terminalResize: (o) => ipcRenderer.send('terminal:resize', o),
  terminalWrite: (o) => ipcRenderer.send('terminal:write', o),
  terminalClose: (id) => ipcRenderer.send('terminal:close', id),
  terminalHasRunningProcess: (id, fresh) => ipcRenderer.invoke('terminal:hasRunningProcess', id, fresh),
  processAlive: (pid) => ipcRenderer.invoke('process:alive', pid),
  releaseAgentSession: (sessionId, tabId) => ipcRenderer.invoke('agent:release-session', sessionId, tabId),
  claudeImage: (query) => ipcRenderer.invoke('history:claude-image', query),
  claudePaste: (query) => ipcRenderer.invoke('history:claude-paste', query),
  readAttachmentPreview: file => ipcRenderer.invoke('fs:attachment-preview', file),
  readOfficePreview: file => ipcRenderer.invoke('fs:office-preview', file),
  openDocument: file => ipcRenderer.invoke('shell:open-document', file),
  readImageFile: (file, opts) => ipcRenderer.invoke('fs:read-image', file, opts),
  pagePreviewImage: url => ipcRenderer.invoke('page:preview-image', url),
  searchImage: query => ipcRenderer.invoke('image:search', query),
  attachmentInfo: (file) => ipcRenderer.invoke('fs:attachment-info', file),
  codexImage: (query) => ipcRenderer.invoke('history:codex-image', query),
  threadAgents: (names) => ipcRenderer.invoke('threads:agents', names),
  usageLimits: (fresh) => ipcRenderer.invoke('usage:limits', !!fresh),
  usageStats: (view, fresh) => ipcRenderer.invoke('usage:stats', view, !!fresh),
  providersStatus: (names) => ipcRenderer.invoke('providers:status', names),
  providersCheckUpdates: () => ipcRenderer.invoke('providers:check-updates'),
  providersUpdateAgent: id => ipcRenderer.invoke('providers:update-agent', id),
  onProviderUpdateProgress: cb => { ipcRenderer.on('providers:update-progress', (_event, progress) => cb(progress)); },
  providersSave: (config) => ipcRenderer.invoke('providers:save', config),
  acpRegistrySearch: (query) => ipcRenderer.invoke('acp-registry:search', query),
  acpRegistryPrepare: (settings) => ipcRenderer.invoke('acp-registry:prepare', settings),
  acpRegistryLogin: (settings) => ipcRenderer.invoke('acp-registry:login', settings),
  acpRegistryIcon: (url) => ipcRenderer.invoke('acp-registry:icon', url),
  onAcpPrepareProgress: cb => { ipcRenderer.on('acp-registry:progress', (_event, progress) => cb(progress)); },
  chatModels: () => ipcRenderer.invoke('chat:models'),
  sttModel: (name) => ipcRenderer.invoke('stt:model', name),
  sttList: () => ipcRenderer.invoke('stt:list'),
  onSttProgress: (cb) => { const h = (_event, p) => cb(p); ipcRenderer.on('stt:progress', h); return () => ipcRenderer.removeListener('stt:progress', h); },
  claudeVoiceStart: (bin, trust) => ipcRenderer.invoke('claude-voice:start', bin, trust),
  claudeVoiceStop: (keep) => ipcRenderer.invoke('claude-voice:stop', keep),
  onClaudeVoiceEnded: (cb) => { ipcRenderer.on('claude-voice:ended', () => cb()); },
  saveThreadAttachment: (id, name, bytes) => ipcRenderer.invoke('threads:save-attachment', id, name, bytes),
  threadHistory: (query) => ipcRenderer.invoke('threads:history', query),
  threadHistorySince: (query, rev) => ipcRenderer.invoke('threads:history-since', query, rev),
  threadHistoryPreview: (query) => ipcRenderer.invoke('threads:history-preview', query),
  searchThreads: (query, ids) => ipcRenderer.invoke('threads:search', query, ids),
  threadSubagentStatus: (query, call) => ipcRenderer.invoke('threads:subagent-status', query, call),
  threadHandoff: (query) => ipcRenderer.invoke('threads:handoff', query),
  threadFork: (query) => ipcRenderer.invoke('threads:fork', query),
  threadDelete: (id, scratchDir, worktree) => ipcRenderer.invoke('threads:delete', id, scratchDir, worktree),
  gitWorktreeAdd: (cwd) => ipcRenderer.invoke('git:worktree-add', cwd),
  threadScratch: () => ipcRenderer.invoke('threads:scratch'),
  createProject: (parent, name) => ipcRenderer.invoke('project:create', parent, name),
  gitBranch: (cwd) => ipcRenderer.invoke('git:branch', cwd),
  faviconGet: (origin) => ipcRenderer.invoke('favicon:get', origin),
  projectIcon: (cwd) => ipcRenderer.invoke('project:icon', cwd),
  chatTitle: (harness, text, model) => ipcRenderer.invoke('chat:title', harness, text, model),
  gitBranches: (cwd) => ipcRenderer.invoke('git:branches', cwd),
  gitPullRequests: (cwd) => ipcRenderer.invoke('git:pull-requests', cwd),
  githubAllPullRequests: (cwds, kind) => ipcRenderer.invoke('github:all-pull-requests', cwds, kind),
  agentLoginStart: (harness, bin) => ipcRenderer.invoke('agent-login:start', harness, bin),
  agentLoginWait: () => ipcRenderer.invoke('agent-login:wait'),
  agentLoginCode: (code) => ipcRenderer.invoke('agent-login:code', code),
  agentLoginCancel: () => ipcRenderer.invoke('agent-login:cancel'),
  agentLoginOpen: () => ipcRenderer.invoke('agent-login:open'),
  githubLoginStart: () => ipcRenderer.invoke('github:login-start'),
  githubLoginWait: () => ipcRenderer.invoke('github:login-wait'),
  githubLoginCancel: () => ipcRenderer.invoke('github:login-cancel'),
  githubLoginOpen: () => ipcRenderer.invoke('github:login-open'),
  gitSnapshot: (cwd) => ipcRenderer.invoke('git:snapshot', cwd),
  gitTurnDiff: (cwd, from, to) => ipcRenderer.invoke('git:turn-diff', cwd, from, to),
  gitUndoTurn: (cwd, from, to, paths) => ipcRenderer.invoke('git:undo-turn', cwd, from, to, paths),
  gitCheckout: (cwd, branch) => ipcRenderer.invoke('git:checkout', cwd, branch),
  attachSessionContext: (id, sessionId) => ipcRenderer.invoke('terminal:session-context', id, sessionId),
  attachWorkspaceContext: (id, context) => ipcRenderer.invoke('terminal:workspace-context', id, context),
  // Coalesce acks: during a flood the renderer acks every batched chunk main sends
  // (~200/s/pty), and each was its own IPC send. Totals per pane are summed and flushed
  // within 4ms (or at 32K chars), which cannot move main's flow accounting materially
  // (its pause/resume hysteresis is 100K/50K chars) — sent/ack sums are unchanged.
  // A reload may drop a pending flush; main's 5s stall timer already recovers lost acks.
  terminalAck: (() => {
    const pending = new Map(); // id -> chars not yet acked to main
    let timer = null;
    const flush = () => {
      clearTimeout(timer); timer = null;
      if (!pending.size) return;
      for (const [id, n] of pending) { try { ipcRenderer.send('terminal:ack', { id, n }); } catch {} }
      pending.clear();
    };
    try { window.addEventListener('pagehide', flush); } catch {}
    return (id, n) => {
      n = Number(n);
      if (!Number.isFinite(n) || n <= 0) return;
      const total = (pending.get(id) || 0) + n;
      pending.set(id, total);
      if (total >= 32768) flush();
      else if (!timer) timer = setTimeout(flush, 4);
    };
  })(),
  onTerminalData: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('terminal:data', l);
    return () => ipcRenderer.removeListener('terminal:data', l);
  },
  // Chat tabs' structured agent sessions (electron/chat-sdk.js): Claude Code stream-json, Codex app-server.
  chatSdkStart: (key, opts) => ipcRenderer.invoke('chat-sdk:start', key, opts),
  chatSdkSend: (key, text, opts) => ipcRenderer.invoke('chat-sdk:send', key, text, opts),
  chatSdkInterrupt: (key) => ipcRenderer.invoke('chat-sdk:interrupt', key),
  chatSdkStopTask: (key, id) => ipcRenderer.invoke('chat-sdk:stop-task', key, id),
  chatSdkRespond: (key, id, answer) => ipcRenderer.invoke('chat-sdk:respond', key, id, answer),
  chatSdkSetAccess: (key, access) => ipcRenderer.invoke('chat-sdk:set-access', key, access),
  chatSdkStop: (key) => ipcRenderer.invoke('chat-sdk:stop', key),
  chatSdkModels: (harness, bin, cwd) => ipcRenderer.invoke('chat-sdk:models', harness, bin, cwd),
  chatSdkModelEfforts: (harness, model) => ipcRenderer.invoke('chat-sdk:model-efforts', harness, model),
  chatSdkSkills: (harness, key, bin, cwd) => ipcRenderer.invoke('chat-sdk:skills', harness, key, bin, cwd),
  onChatSdkEvent: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('chat-sdk:event', l);
    return () => ipcRenderer.removeListener('chat-sdk:event', l);
  },
  // A command or an agent (Claude Code / Codex) response finished in a terminal.
  onTerminalFinished: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('terminal:finished', l);
    return () => ipcRenderer.removeListener('terminal:finished', l);
  },
  focusWindow: () => ipcRenderer.send('window:focus'),
  onTerminalExit: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('terminal:exit', l);
    return () => ipcRenderer.removeListener('terminal:exit', l);
  },
  // An agent CLI exited and its PTY was replaced by a shell under the same id.
  onTerminalAgentExit: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('terminal:agent-exit', l);
    return () => ipcRenderer.removeListener('terminal:agent-exit', l);
  },

  // Native WebContentsView browser tabs (owned in the main process)
  browserCreate: (id, url) => ipcRenderer.send('browser:create', id, url),
  browserRead: (id, options) => ipcRenderer.invoke('browser:read', id, options),
  browserAct: (id, act) => ipcRenderer.invoke('browser:act', id, act),
  browserEvaluate: (target, expression, timeoutMs) => ipcRenderer.invoke('browser:evaluate', target, expression, timeoutMs),
  browserInput: (target, op) => ipcRenderer.invoke('browser:input', target, op),
  browserRun: (target, req) => ipcRenderer.invoke('browser:run', target, req),
  browserFrames: (target, opts) => ipcRenderer.invoke('browser:frames', target, opts),
  browserLogs: (target) => ipcRenderer.invoke('browser:logs', target),
  browserNetIdle: (target, opts) => ipcRenderer.invoke('browser:net-idle', target, opts),
  // The browser's command bar (browser-pilot.js): op 'say' | 'warm' | 'stop' | 'close', target {paneId, tabId}.
  browserPilot: (op, target, text) => ipcRenderer.invoke('browser:pilot', op, target, text),
  onBrowserPilot: (cb) => { const l = (_e, target, ev) => cb(target, ev); ipcRenderer.on('browser:pilot-event', l); return () => ipcRenderer.removeListener('browser:pilot-event', l); },
  browserTargetId: (target) => ipcRenderer.invoke('browser:targetId', target),
  browserInputAbort: (target) => ipcRenderer.invoke('browser:input-abort', target),
  browserAgentLock: (target, blocked) => ipcRenderer.send('browser:agent-lock', target, blocked),
  onBrowserCursorEvent: (cb) => {
    const l = (_e, data) => cb(data);
    ipcRenderer.on('browser:cursor-event', l);
    return () => ipcRenderer.removeListener('browser:cursor-event', l);
  },
  browserCapture: (target, opts) => ipcRenderer.invoke('browser:capture', target, opts),
  browserResize: (id, rect) => ipcRenderer.send('browser:resize', id, rect),
  browserShow: (id) => ipcRenderer.send('browser:show', id),
  browserHide: (id) => ipcRenderer.send('browser:hide', id),
  browserNavigate: (id, url) => ipcRenderer.send('browser:navigate', id, url),
  browserBack: (id) => ipcRenderer.send('browser:back', id),
  browserForward: (id) => ipcRenderer.send('browser:forward', id),
  browserReload: (id) => ipcRenderer.invoke('browser:reload', id),
  browserZoom: (id, level) => ipcRenderer.send('browser:zoom', id, level),
  browserDestroy: (id) => ipcRenderer.send('browser:destroy', id),
  browserSetShortcuts: (list) => ipcRenderer.send('browser:shortcuts', list),
  browserDevTools: (pageId, open, dock) => ipcRenderer.invoke('browser:devtools', pageId, open, dock),
  browserDevToolsPreview: pageId => ipcRenderer.invoke('browser:devtools-preview', pageId),
  browserDevToolsBounds: (pageId, rect) => ipcRenderer.send('browser:devtools-bounds', pageId, rect),
  onBrowserDevToolsToggle: (cb) => {
    const l = (_e, id) => cb(id);
    ipcRenderer.on('browser:devtools-toggle', l);
    return () => ipcRenderer.removeListener('browser:devtools-toggle', l);
  },
  onBrowserKey: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('browser:key', l);
    return () => ipcRenderer.removeListener('browser:key', l);
  },
  // A browser tab's page asked for its find bar (Ctrl+F or the right-click menu): the page's webContents id.
  onBrowserFind: (cb) => {
    const l = (_e, id) => cb(id);
    ipcRenderer.on('browser:find', l);
    return () => ipcRenderer.removeListener('browser:find', l);
  },
  // A browser tab's page zoomed (Ctrl+wheel, Ctrl+= / - / 0): (page's webContents id, zoom level).
  onBrowserZoom: (cb) => {
    const l = (_e, id, level) => cb(id, level);
    ipcRenderer.on('browser:zoomed', l);
    return () => ipcRenderer.removeListener('browser:zoomed', l);
  },
  // A browser tab's page started or stopped making sound: (page's webContents id, audible).
  onBrowserAudible: (cb) => {
    const l = (_e, id, audible) => cb(id, audible);
    ipcRenderer.on('browser:audible', l);
    return () => ipcRenderer.removeListener('browser:audible', l);
  },
  // A browser tab's page got Ctrl+H (its history drawer): the page's webContents id.
  onBrowserHistory: (cb) => {
    const l = (_e, id) => cb(id);
    ipcRenderer.on('browser:history', l);
    return () => ipcRenderer.removeListener('browser:history', l);
  },
  // "Open link/image in new tab" from a page's right-click menu: { id (the page's webContents id), url }.
  onBrowserOpenTab: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('browser:open-tab', l);
    return () => ipcRenderer.removeListener('browser:open-tab', l);
  },
  onBrowserEvent: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('browser:event', l);
    return () => ipcRenderer.removeListener('browser:event', l);
  },

  // Settings window (separate BrowserWindow)
  settingsOpen: () => ipcRenderer.send('settings:open'),
  settingsClose: () => ipcRenderer.send('settings:close'),
  settingsChanged: () => ipcRenderer.send('settings:changed'),
  onSettingsChanged: (cb) => {
    const l = () => cb();
    ipcRenderer.on('settings:changed', l);
    return () => ipcRenderer.removeListener('settings:changed', l);
  },
  onSettingsWindowState: (cb) => {
    const l = (_e, d) => cb(d);
    ipcRenderer.on('settings:window', l);
    return () => ipcRenderer.removeListener('settings:window', l);
  },

  // Quit confirmation (OS close button → renderer modal)
  onAppCloseRequest: (cb) => {
    const l = () => cb();
    ipcRenderer.on('app:confirm-close', l);
    return () => ipcRenderer.removeListener('app:confirm-close', l);
  },
  appCloseConfirmed: () => ipcRenderer.send('app:close-confirmed'),

  // Config directory (~/.terminalvibe/)
  configGetPath: () => ipcRenderer.invoke('config:getPath'),

  // Profiles
  profilesList: () => ipcRenderer.invoke('profiles:list'),
  profilesCreate: (o) => ipcRenderer.invoke('profiles:create', o),
  profilesUpdate: (o) => ipcRenderer.invoke('profiles:update', o),
  profilesDelete: (id) => ipcRenderer.invoke('profiles:delete', id),
  profilesSetDefault: (id) => ipcRenderer.invoke('profiles:setDefault', id),
  profilesSwitch: (id) => ipcRenderer.invoke('profiles:switch', id),
  profilesSwitchInPlace: (id) => ipcRenderer.invoke('profiles:switchInPlace', id),
  configReadState: () => ipcRenderer.invoke('config:readState'),
  configWriteState: (state) => ipcRenderer.invoke('config:writeState', state),
  configReadCustomThemes: () => ipcRenderer.invoke('config:readCustomThemes'),
  configWriteCustomThemes: (themes) => ipcRenderer.invoke('config:writeCustomThemes', themes),
  configReadThemeFile: (name) => ipcRenderer.invoke('config:readThemeFile', name),
  configWriteThemeFile: (name, theme) => ipcRenderer.invoke('config:writeThemeFile', name, theme),
  configDeleteThemeFile: (name) => ipcRenderer.invoke('config:deleteThemeFile', name),
  configListThemeFiles: () => ipcRenderer.invoke('config:listThemeFiles'),

  // Images stored as files in ~/.terminalvibe/images/ (backgrounds, icons)
  configWriteImages: (images) => ipcRenderer.invoke('config:writeImages', images),
  configReadImage: (id) => ipcRenderer.invoke('config:readImage', id),
});
