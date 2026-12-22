#!/usr/bin/env node
// Linux/macOS build of electron/mcp-front.rs, the ~1 MB stand-in for each agent's delegate-mcp.js server (Windows:
// npm run build:win-helper). Skipped when it is up to date; without rustc the app runs the Node server directly.
const fs = require('fs'), path = require('path');
const { spawnSync } = require('child_process');
const src = path.join(__dirname, '..', 'electron', 'mcp-front.rs'), out = src.slice(0, -3);
const mtime = f => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
if (process.platform !== 'win32' && mtime(out) < mtime(src)) {
  // Static on Linux: a binary linked on a newer distro would not start on one with an older glibc.
  const r = spawnSync('rustc', ['--edition', '2021', '-C', 'opt-level=s', '-C', 'panic=abort', '-C', 'strip=symbols',
    ...(process.platform === 'linux' ? ['-C', 'target-feature=+crt-static'] : []), '-o', out, src], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.error || r.status) console.warn(`[build] mcp-front not built (${r.error?.code === 'ENOENT' ? 'rustc is not installed' : `rustc failed: ${r.error?.message || r.status}`}): each agent runs the full Node server`);
  else console.log('[build] mcp-front built');
}
