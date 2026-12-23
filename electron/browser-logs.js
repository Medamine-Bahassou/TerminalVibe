// What DevTools would show for an embedded page: its console and its failed requests, for browser_read({ logs: true }).
const KEEP = 200, MAX_CHARS = 8000;
const pages = new WeakMap(); // webContents -> [{ line, count }], oldest first
// What each page is still waiting for, so a read after a click comes when the answer is in, not after a guessed pause.
const nets = new WeakMap(); // webContents -> { open: request id -> { url, start }, ended: url -> { start, end }, socket }

// Addresses go to the agent without credentials, query or hash: those carry tokens.
function shortUrl(raw) {
  try {
    const u = new URL(raw);
    return (u.host ? `${u.protocol}//${u.host}${u.pathname}` : u.protocol + u.pathname).slice(0, 300);
  } catch { return ''; }
}

function add(wc, line) {
  const entries = pages.get(wc);
  if (!entries) return; // not an embedded page
  const last = entries[entries.length - 1];
  if (last?.line === line) { last.count++; return; }
  entries.push({ line, count: 1 });
  if (entries.length > KEEP) entries.shift();
}

function watchPage(wc) {
  pages.set(wc, []);
  nets.set(wc, { open: new Map(), ended: new Map(), socket: false });
  // As in DevTools, a new document starts a new log: an error fixed since must not show up after a reload.
  wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) { pages.set(wc, []); nets.get(wc).socket = false; } });
  wc.on('console-message', e => {
    if (e.sourceId?.startsWith('node:electron/')) return; // Electron's own development warnings, not the page's
    const at = shortUrl(e.sourceId);
    add(wc, `${e.level}: ${String(e.message).slice(0, 500)}${at ? ` (${at}:${e.lineNumber})` : ''}`);
  });
}

// Requests the page started since `since` that are still open; waits up to maxMs for them to end. Images, fonts and
// beacons don't count: no text comes of them. Nor does a poll that was already going round before `since`.
async function netIdle(wc, { since = 0, maxMs = 0 } = {}) {
  const net = nets.get(wc), end = Date.now() + Math.min(maxMs, 5000);
  if (!net) return { waited: false, pending: [] };
  const looping = r => { const last = net.ended.get(r.url); return !!last && last.start < since && last.end >= since; };
  for (let waited = false; ; waited = true) {
    const pending = [...net.open.values()].filter(r => r.start >= since && !looping(r)).map(r => r.url);
    if (!pending.length || wc.isDestroyed() || Date.now() >= end) return { waited, pending, ...(net.socket ? { socket: true } : {}) };
    await new Promise(r => setTimeout(r, 10));
  }
}

// Electron keeps one listener per webRequest event and session: nothing else may listen to these three.
function watchRequests(session, fromId) {
  const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
  const failed = (d, why) => {
    const wc = d.webContentsId && fromId(d.webContentsId);
    if (wc) add(wc, `request failed: ${d.method} ${shortUrl(d.url)} ${why} (${d.resourceType})`);
  };
  session.webRequest.onSendHeaders({ ...filter, types: ['mainFrame', 'subFrame', 'script', 'xhr', 'webSocket'] }, d => {
    const wc = d.webContentsId && fromId(d.webContentsId), net = wc && nets.get(wc);
    if (!net) return;
    if (d.resourceType === 'webSocket') net.socket = true;
    else if (!net.open.has(d.id)) net.open.set(d.id, { url: `${d.method} ${shortUrl(d.url)}`, start: Date.now() }); // a redirect keeps its id
  });
  const ended = d => {
    const wc = d.webContentsId && fromId(d.webContentsId), net = wc && nets.get(wc), r = net?.open.get(d.id);
    if (!r) return;
    net.open.delete(d.id);
    net.ended.delete(r.url); net.ended.set(r.url, { start: r.start, end: Date.now() });
    if (net.ended.size > KEEP) net.ended.delete(net.ended.keys().next().value);
  };
  session.webRequest.onCompleted(filter, d => { ended(d); if (d.statusCode >= 400) failed(d, d.statusCode); });
  // ERR_ABORTED is a request the page itself gave up on (leaving, cancelling): not a failure.
  session.webRequest.onErrorOccurred(filter, d => { ended(d); if (d.error !== 'net::ERR_ABORTED') failed(d, d.error); });
}

// The newest entries that fit, oldest first; `older` counts the ones left out.
function readLogs(wc) {
  const entries = pages.get(wc) || [], lines = [];
  let chars = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const { line, count } = entries[i];
    chars += line.length;
    if (chars > MAX_CHARS) break;
    lines.unshift(count > 1 ? `${line} ×${count}` : line);
  }
  return { logs: lines, ...(lines.length < entries.length ? { olderLogs: entries.length - lines.length } : {}) };
}

module.exports = { watchPage, watchRequests, readLogs, netIdle };
