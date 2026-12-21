// What DevTools would show for an embedded page: its console and its failed requests, for browser_read({ logs: true }).
const KEEP = 200, MAX_CHARS = 8000;
const pages = new WeakMap(); // webContents -> [{ line, count }], oldest first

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
  // As in DevTools, a new document starts a new log: an error fixed since must not show up after a reload.
  wc.on('did-start-navigation', e => { if (e.isMainFrame && !e.isSameDocument) pages.set(wc, []); });
  wc.on('console-message', e => {
    if (e.sourceId?.startsWith('node:electron/')) return; // Electron's own development warnings, not the page's
    const at = shortUrl(e.sourceId);
    add(wc, `${e.level}: ${String(e.message).slice(0, 500)}${at ? ` (${at}:${e.lineNumber})` : ''}`);
  });
}

// Electron keeps one listener per webRequest event and session: nothing else may listen to these two.
function watchRequests(session, fromId) {
  const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
  const failed = (d, why) => {
    const wc = d.webContentsId && fromId(d.webContentsId);
    if (wc) add(wc, `request failed: ${d.method} ${shortUrl(d.url)} ${why} (${d.resourceType})`);
  };
  session.webRequest.onCompleted(filter, d => { if (d.statusCode >= 400) failed(d, d.statusCode); });
  // ERR_ABORTED is a request the page itself gave up on (leaving, cancelling): not a failure.
  session.webRequest.onErrorOccurred(filter, d => { if (d.error !== 'net::ERR_ABORTED') failed(d, d.error); });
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

module.exports = { watchPage, watchRequests, readLogs };
