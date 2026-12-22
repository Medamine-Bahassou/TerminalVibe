#!/usr/bin/env node
/**
 * Builds dist/ for the Electron app: copies the frontend assets (the packaged
 * app loads dist/index.html via loadFile).
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'dist');
const vendorDir = path.join(root, 'vendor');

// vendor/ is gitignored and never committed, so on a fresh checkout (e.g. CI)
// it does not exist. Rebuild any missing vendor file straight from
// node_modules — same mapping as scripts/build-vendor.js — instead of
// shipping a dist/ with 404ing <script> tags (which used to kill app.js
// before boot and leave the packaged app stuck on the splash screen).
function ensureVendorFile(vendorRel, nmRel) {
  const dst = path.join(vendorDir, vendorRel);
  if (fs.existsSync(dst)) return;
  const src = path.join(root, nmRel);
  if (!fs.existsSync(src)) {
    throw new Error(`[build] missing vendor source: ${nmRel} (needed for vendor/${vendorRel})`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  console.log('[build] vendor rebuilt from node_modules:', vendorRel);
}

ensureVendorFile(path.join('xterm', 'xterm.js'), path.join('node_modules', 'xterm', 'lib', 'xterm.js'));
ensureVendorFile(path.join('xterm', 'xterm.css'), path.join('node_modules', 'xterm', 'css', 'xterm.css'));
for (const addon of ['fit', 'web-links', 'search', 'unicode11', 'webgl', 'canvas', 'image']) {
  const name = `xterm-addon-${addon}`;
  ensureVendorFile(path.join('xterm', `${name}.js`), path.join('node_modules', name, 'lib', `${name}.js`));
}
ensureVendorFile('split.min.js', path.join('node_modules', 'split.js', 'dist', 'split.min.js'));
ensureVendorFile('coloris.min.js', path.join('node_modules', '@melloware', 'coloris', 'dist', 'umd', 'coloris.min.js'));
ensureVendorFile('coloris.min.css', path.join('node_modules', '@melloware', 'coloris', 'dist', 'coloris.min.css'));
// Mermaid diagrams in chat replies; loaded on demand by app.js (renderMermaidBlocks), not from index.html.
require('./build-mermaid.js');
// KaTeX for $…$ / $$…$$ math in chat replies; loaded on demand by app.js (renderMathBlocks). Only woff2 fonts are shipped.
ensureVendorFile(path.join('katex', 'katex.min.js'), path.join('node_modules', 'katex', 'dist', 'katex.min.js'));
ensureVendorFile(path.join('katex', 'katex.min.css'), path.join('node_modules', 'katex', 'dist', 'katex.min.css'));
for (const f of fs.readdirSync(path.join(root, 'node_modules', 'katex', 'dist', 'fonts')).filter(f => f.endsWith('.woff2')))
  ensureVendorFile(path.join('katex', 'fonts', f), path.join('node_modules', 'katex', 'dist', 'fonts', f));
ensureVendorFile('highlight.min.js', path.join('node_modules', '@highlightjs', 'cdn-assets', 'highlight.min.js'));
ensureVendorFile('qrcode.js', path.join('node_modules', 'qrcode-generator', 'dist', 'qrcode.js'));
// Vosk speech recognition (WASM) for composer dictation; loaded on demand by app.js.
ensureVendorFile('vosk.js', path.join('node_modules', 'vosk-browser', 'dist', 'vosk.js'));
// @git-diff-view/core parses the chat's diff panel; it ships ESM only, so it is bundled into a global (GitDiffViewCore).
// Its lowlight highlighter (~1MB with highlight.js) is stubbed out: the app colors lines with the hljs above.
if (!fs.existsSync(path.join(vendorDir, 'git-diff-view-core.min.js'))) {
  require('esbuild').buildSync({
    entryPoints: [path.join(root, 'node_modules', '@git-diff-view', 'core', 'dist', 'esm', 'index.mjs')],
    bundle: true, minify: true, format: 'iife', globalName: 'GitDiffViewCore',
    outfile: path.join(vendorDir, 'git-diff-view-core.min.js'),
    alias: { '@git-diff-view/lowlight': path.join(__dirname, 'lowlight-stub.mjs') },
  });
  console.log('[build] vendor rebuilt from node_modules: git-diff-view-core.min.js');
}
// Always regenerated: OpenUI's runtime + our library (vendor/openui.min.js) and the agent prompt.
require('./build-openui.js');
// The native front of each agent's MCP server (skipped when up to date).
require('./build-mcp-front.js');
// Always regenerated: the icon alias map lives in scripts/build-icons.js.
require('./build-icons.js');
// Always regenerated: the class list changes with every frontend edit.
require('./build-tailwind.js');

const assets = ['index.html', 'app.js', 'browser-snapshot.js', 'browser-act.js', 'proc-icons.js', 'acp-icons.js', 'openui.js', 'style.css', 'workspace.css', 'workspace-late.css', 'workspace-settings.css', 'workspace-tasks.css', 'logo.png', 'logo-app.svg'];

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });

for (const a of assets) {
  fs.copyFileSync(path.join(root, a), path.join(dist, a));
}

// Minify the shipped .js/.css assets in dist/ (the packaged app parses them at
// boot; the repo copies stay readable for the slice-based tests). esbuild is a
// devDependency; when it is absent (e.g. a production-only install) this is a
// no-op and the plain copies ship instead.
let esbuild = null;
try { esbuild = require('esbuild'); } catch { console.warn('[build] esbuild not available; dist assets left unminified'); }
if (esbuild) {
  let before = 0, after = 0, count = 0;
  for (const a of assets) {
    if (!/\.(js|css)$/.test(a)) continue;
    // browser-act.js / browser-snapshot.js are serialized into guests via Function.toString();
    // minifying them drops file-scope helpers (keepNames) and the guest copy then throws
    // "h is not defined" / "p is not a function" on real pages (Draw.io). Ship them verbatim.
    if (a === 'browser-act.js' || a === 'browser-snapshot.js') continue;
    const file = path.join(dist, a);
    const src = fs.readFileSync(file, 'utf8');
    const { code } = esbuild.transformSync(src, a.endsWith('.css')
      ? { loader: 'css', minify: true }
      : { loader: 'js', minify: true, keepNames: true, target: 'es2022' });
    fs.writeFileSync(file, code);
    before += Buffer.byteLength(src);
    after += Buffer.byteLength(code);
    count++;
  }
  console.log(`[build] minified ${count} assets with esbuild (${(before / 1024).toFixed(1)} KB -> ${(after / 1024).toFixed(1)} KB)`);
}

fs.cpSync(path.join(root, 'fonts'), path.join(dist, 'fonts'), { recursive: true });
fs.cpSync(path.join(root, 'sounds'), path.join(dist, 'sounds'), { recursive: true });
fs.cpSync(path.join(root, 'icons'), path.join(dist, 'icons'), { recursive: true });

// index.html references everything in vendor/ with the vendor/ prefix
fs.cpSync(vendorDir, path.join(dist, 'vendor'), { recursive: true });

// Final sanity check: every <script src="vendor/..."> in index.html must
// exist in dist/, otherwise the packaged app would boot to a stuck splash.
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf-8');
const missing = [];
for (const m of html.matchAll(/src="(vendor\/[^"]+)"/g)) {
  if (!fs.existsSync(path.join(dist, m[1]))) missing.push(m[1]);
}
for (const m of html.matchAll(/href="(vendor\/[^"]+)"/g)) {
  if (!fs.existsSync(path.join(dist, m[1]))) missing.push(m[1]);
}
if (missing.length) throw new Error('[build] dist/ missing referenced assets: ' + [...new Set(missing)].join(', '));

console.log('[build] dist/ written to', dist);
