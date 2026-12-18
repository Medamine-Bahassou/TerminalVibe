// JS evaluation + file-input injection for embedded browser guests.
//
// Why: canvas/editor sites (draw.io, Excalidraw, Figma-like apps) cannot be driven
// reliably by coordinate drags alone — their viewports pan/zoom under the pointer,
// panels are nested scroll containers, and handles are a few px wide. Evaluating
// JS lets an agent read exact rects/state and call the app's own APIs; setting
// files on <input type=file> lets it load real documents (.drawio, .excalidraw,
// images) instead of painting pixels. Both go through main-process IPC only
// (renderer calls are sender-checked in main.js), never from page content.

const fs = require('fs');
const path = require('path');

const MAX_CODE = 100000;
const MAX_RESULT = 100000;
const MAX_FILES = 20;
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_MS = 120000;

function validateEvalCode(code) {
  if (typeof code !== 'string' || !code.trim()) throw new Error('code must be a non-empty JavaScript string');
  if (code.length > MAX_CODE) throw new Error(`code is too large (max ${MAX_CODE} chars)`);
  return code;
}

function validateTimeoutMs(v) {
  if (v === undefined) return DEFAULT_TIMEOUT_MS;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 100 || n > MAX_TIMEOUT_MS) throw new Error(`timeoutMs must be 100–${MAX_TIMEOUT_MS}`);
  return Math.round(n);
}

// executeJavaScript already serializes the completion value; cap oversized results
// here so a page returning its whole DOM can't blow up the control channel.
function capResult(value) {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  let text;
  try { text = JSON.stringify(value); } catch { return '[unserializable result]'; }
  if (text === undefined) return null;
  if (text.length <= MAX_RESULT) return value;
  return { __truncated: true, preview: text.slice(0, MAX_RESULT) };
}

async function runEval(wc, code, timeoutMs) {
  const src = validateEvalCode(code);
  const limit = validateTimeoutMs(timeoutMs);
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page is not ready');
  // Electron's executeJavaScript throws a generic "Script failed to execute"
  // with none of the page's message. Wrap in-page so the real error surfaces —
  // but sites with a strict CSP (draw.io: script-src without 'unsafe-eval')
  // refuse the nested eval(). CDP-evaluated top-level code bypasses CSP, so on
  // a CSP refusal fall back to executing the user's code directly (losing the
  // page error text, but keeping the capability on locked-down sites).
  const wrapped = `(async()=>{try{return await eval(${JSON.stringify(src)})}catch(e){return {__tvEvalError:String(e&&e.message||e)}}})()`;
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Evaluation timed out after ${limit}ms`)), limit); });
  const run = js => wc.executeJavaScript(js, false);
  try {
    let value = await Promise.race([run(wrapped), timeout]);
    if (value && typeof value === 'object' && '__tvEvalError' in value) {
      const msg = String(value.__tvEvalError);
      if (/unsafe-eval|Content Security Policy|EvalError/i.test(msg)) {
        value = await Promise.race([run(src), timeout]);
      } else throw new Error(msg);
    }
    return capResult(value);
  } finally {
    clearTimeout(timer);
  }
}

function validateSetFilesParams(files, selector) {
  if (!Array.isArray(files) || !files.length || files.length > MAX_FILES) throw new Error(`files must be an array of 1–${MAX_FILES} absolute paths`);
  for (const f of files) {
    if (typeof f !== 'string' || !f || f.length > 4096 || !path.isAbsolute(f)) throw new Error('each file must be an absolute path string');
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new Error(`File not found: ${f}`);
  }
  const sel = selector === undefined ? 'input[type="file"]' : selector;
  if (typeof sel !== 'string' || !sel.trim() || sel.length > 500) throw new Error('selector must be a CSS selector string (max 500 chars)');
  return { files: [...files], selector: sel.trim() };
}

// CDP DOM.setFileInputFiles is the reliable way to set <input type=file> files
// (synthetic DataTransfer assignment is ignored by many apps and by React
// controlled inputs). Attach only if not already attached (DevTools may own it).
async function setFilesOnGuest(wc, files, selector) {
  if (!wc || wc.isDestroyed?.()) throw new Error('Browser page is not ready');
  const { files: list, selector: sel } = validateSetFilesParams(files, selector);
  const dbg = wc.debugger;
  if (!dbg) throw new Error('File injection is unavailable for this browser surface');
  const wasAttached = !!dbg.isAttached?.();
  if (!wasAttached) dbg.attach('1.3');
  try {
    await dbg.sendCommand('DOM.enable');
    const { root } = await dbg.sendCommand('DOM.getDocument', { depth: -1 });
    const { nodeId } = await dbg.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: sel });
    if (!nodeId) throw new Error(`No file input matches selector: ${sel}`);
    await dbg.sendCommand('DOM.setFileInputFiles', { files: list, nodeId });
    return { set: list.length, selector: sel };
  } finally {
    if (!wasAttached) { try { dbg.detach(); } catch {} }
  }
}

module.exports = { validateEvalCode, validateTimeoutMs, capResult, runEval, validateSetFilesParams, setFilesOnGuest, MAX_CODE, MAX_RESULT, MAX_TIMEOUT_MS };
