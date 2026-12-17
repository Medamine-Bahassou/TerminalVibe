const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
let worker, pending, buffer = '';
let _script = null; // the worker script never changes mid-run; reading it per respawn was a sync read on the snapshot path
// The persistent PowerShell worker costs ~60-90 MB resident. It exists to
// avoid a cold PowerShell spawn per snapshot, but once snapshots stop coming
// (window minimized/backgrounded, no terminals) it should give the memory
// back; the next snapshot respawns it transparently (async table refresh
// already tolerates the slower first call).
const IDLE_KILL_MS = 30000;
let _idleTimer = null;
function armIdleKill() {
  clearTimeout(_idleTimer);
  _idleTimer = setTimeout(() => {
    if (!worker) return;
    const stale = worker;
    worker = null; buffer = '';
    try { stale.kill(); } catch {}
  }, IDLE_KILL_MS);
  _idleTimer.unref?.();
}
function snapshot() {
  clearTimeout(_idleTimer);
  if (pending) return pending.promise;
  if (!worker) {
    // Read the script in Node: PowerShell cannot open a file inside app.asar.
    let script = _script;
    try { if (!script) script = _script = fs.readFileSync(path.join(__dirname, 'windows-process-worker.ps1'), 'utf8'); }
    catch (err) { return Promise.reject(err); } // a sync throw here would escape proc.js's refresh as an unhandled rejection
    worker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    const child = worker;
    const fail = () => {
      if (worker !== child) return;
      worker = null; buffer = '';
      if (pending) { const job = pending; pending = null; clearTimeout(job.timer); job.reject(new Error('Native process snapshot unavailable')); }
      try { child.kill(); } catch {}
    };
    child.on('error', fail); child.on('exit', fail);
    child.stdin.on('error', fail);
    child.stdout.on('data', data => {
      if (worker !== child) return; // late output from a killed worker must not resolve the next job
      buffer += data.toString();
      const end = buffer.indexOf('END\r\n');
      if (end < 0) return;
      const result = buffer.slice(0, end); buffer = buffer.slice(end + 5);
      if (!pending) return;
      const job = pending; pending = null; clearTimeout(job.timer);
      if (result.includes('ERROR')) job.reject(new Error('Native process snapshot failed'));
      else { job.resolve(result); armIdleKill(); }
    });
    child.unref(); child.stdin.unref(); child.stdout.unref();
  }
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  const child = worker;
  const timer = setTimeout(() => { if (worker === child) { worker = null; buffer = ''; pending = null; child.kill(); reject(new Error('Process snapshot timed out')); } }, 5000);
  pending = { promise, resolve, reject, timer };
  try { child.stdin.write('snapshot\n'); }
  catch (err) { // worker died before its exit event landed: fail this job instead of throwing past the caller
    if (worker === child) { worker = null; buffer = ''; }
    const job = pending; pending = null; clearTimeout(job.timer); job.reject(err);
    try { child.kill(); } catch {}
  }
  return promise;
}
module.exports = { snapshot };
