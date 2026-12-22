// Dev-mode static server: serves the project root (index.html, app.js, style.css, vendor/, logo).
// In production the window loads dist/index.html directly via loadFile.
const http = require('http');
const fs = require('fs');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = parseInt(process.env.APP_PORT || '7769', 10);
const ROOT = path.join(__dirname, '..');
const skillManager = require('./skill-manager').createSkillManager();

const MIME = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.wasm': 'application/wasm',
  '.pdf': 'application/pdf',
};

http.createServer((req, res) => {
  // npm run dev also serves the UI from this origin. Keep local history
  // available here rather than letting /api requests fall through to files.
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(req.headers.host || '')) { res.writeHead(403); return res.end(); }
  const parsed = new URL(req.url, `http://${HOST}:${PORT}`);
  if (parsed.pathname === '/api/skills') {
    require('./skill-http').handleSkillRequest(req, res, skillManager);
    return;
  }
  let urlPath;
  try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); } catch { res.writeHead(400); return res.end(); }
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.join(ROOT, path.normalize(urlPath));
  if (!filePath.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    // Always asked again (no-cache), but an unchanged file keeps its place in Chromium's cache, and with it the compiled
    // bytecode of app.js and xterm.js: without a validator they were compiled from scratch on every launch.
    const etag = `"${require('crypto').createHash('sha1').update(data).digest('base64')}"`;
    const headers = { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, headers);
    res.end(data);
  });
}).listen(PORT, HOST, () => console.log(`[dev-server] Serving ${ROOT} on http://${HOST}:${PORT}`));
