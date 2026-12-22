#!/usr/bin/env node
/**
 * Builds vendor/mermaid.min.js: mermaid's own bundle with a faster getConfig().
 * Mermaid deep-copies its whole config on every getConfig() call, hundreds of times per diagram, through a generic
 * merge: more than half the time of drawing a flowchart. fastCopy returns the same copy (assignWithDepth({}, config),
 * depth 2) directly. If a mermaid update changes that line, the plain bundle ships instead: slower, still correct.
 */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');

function fastCopy(o, depth) {
  if (Array.isArray(o)) return [...new Set(o)]; // the merge skips values the array already has
  if (depth <= 0) return { ...o };
  const copy = {};
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v === null) continue; // the merge drops nulls
    copy[k] = typeof v === 'object' ? fastCopy(v, depth - 1) : v;
  }
  return copy;
}

function build() {
  const src = fs.readFileSync(path.join(root, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'), 'utf8');
  let hits = 0;
  const out = src.replace(/\(\(\)=>[\w$]+\(\{\},([\w$]+)\),"getConfig"\)/g, (_, config) => { hits++; return `(()=>(${fastCopy})(${config},2),"getConfig")`; });
  if (hits !== 1) console.warn(`[build] mermaid: getConfig matched ${hits} times, shipping it unpatched`);
  fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(root, 'vendor', 'mermaid.min.js'), hits === 1 ? out : src);
}

build();
