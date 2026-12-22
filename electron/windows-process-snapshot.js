const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
let worker, pending, buffer = '';
let _script = null; // the worker script never changes mid-run; reading it per respawn was a sync read on the snapshot path
// The Rust helper (windows-process-worker.rs) does the same job in ~1 MB. A build without it, or one where it
// fails (blocked by antivirus, say), uses the PowerShell worker. Executables can't run from inside app.asar.
const HELPER = path.join(__dirname, 'windows-process-worker.exe').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
let useHelper = fs.existsSync(HELPER);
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
    try { if (!script && !useHelper) script = _script = fs.readFileSync(path.join(__dirname, 'windows-process-worker.ps1'), 'utf8'); }
    catch (err) { return Promise.reject(err); } // a sync throw here would escape proc.js's refresh as an unhandled rejection
    const options = { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] };
    try { worker = useHelper ? spawn(HELPER, [], options) : spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options); }
    catch (err) { useHelper = false; return Promise.reject(err); } // spawn throws at once when a policy or antivirus blocks the file
    const child = worker;
    const fail = () => {
      if (worker !== child) return;
      worker = null; buffer = ''; useHelper = false;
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
  const timer = setTimeout(() => { if (worker === child) { worker = null; buffer = ''; pending = null; useHelper = false; child.kill(); reject(new Error('Process snapshot timed out')); } }, 5000);
  pending = { promise, resolve, reject, timer };
  try { child.stdin.write('snapshot\n'); }
  catch (err) { // worker died before its exit event landed: fail this job instead of throwing past the caller
    if (worker === child) { worker = null; buffer = ''; }
    const job = pending; pending = null; clearTimeout(job.timer); job.reject(err);
    try { child.kill(); } catch {}
  }
  return promise;
}
// One listing from the helper ('tasks' or 'ports', see the .rs file). Rejects when there is no helper: use PowerShell.
const helperList = mode => new Promise((resolve, reject) => {
  if (!useHelper) return reject(new Error('No native process helper'));
  execFile(HELPER, [mode], { timeout: 5000, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout) => err ? reject(err) : resolve(stdout));
});
module.exports = { snapshot, helperList };
