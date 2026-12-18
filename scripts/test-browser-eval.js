#!/usr/bin/env node
// Isolated real Electron guest: browser_evaluate + browser_set_files core logic.
// No user tabs, sessions, or network requests.
const fs = require('fs');
const os = require('os');
const path = require('path');
if (!process.versions.electron) {
  const result = require('child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], {
    stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' }
  });
  process.exit(result.status ?? 1);
}
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const { runEval, setFilesOnGuest, validateEvalCode, validateSetFilesParams, capResult } = require('../electron/browser-eval');

const timer = setTimeout(() => { console.error('Browser eval test timed out'); app.exit(1); }, 60000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { webviewTag: true, backgroundThrottling: false } });
  await win.loadURL('about:blank');
  const fixture = '<meta http-equiv="Content-Security-Policy" content="script-src \'unsafe-inline\'">'
    + '<title>Eval Fixture</title>'
    + '<input type="file" id="f">'
    + '<div id="panel" style="overflow:auto;height:50px"><div style="height:500px">tall</div></div>'
    + '<script>window.changed=[];document.getElementById("f").addEventListener("change",e=>{window.changed.push(e.target.files[0]?.name||null);});</script>';
  await win.loadURL('data:text/html,' + encodeURIComponent(fixture));
  await win.webContents.executeJavaScript('document.readyState');
  const guest = win.webContents;
  try {
    // Validation (no guest needed)
    assert.throws(() => validateEvalCode(''), /non-empty/);
    assert.throws(() => validateEvalCode('x'.repeat(100001)), /too large/);
    assert.throws(() => validateSetFilesParams([], undefined), /1–20/);
    assert.throws(() => validateSetFilesParams(['relative.txt'], undefined), /absolute/);
    assert.throws(() => validateSetFilesParams(['/definitely/not/here.bin'], undefined), /not found/i);
    assert.equal(capResult(undefined), null);
    assert.equal(capResult('x'.repeat(200000)).length, 200000, 'strings pass through (guest already serialized)');
    const capped = capResult({ blob: 'x'.repeat(200000) });
    assert.equal(capped.__truncated, true);
    assert.ok(capped.preview.length <= 100000);

    // Eval: values, DOM, errors, async, timeout
    assert.equal(await runEval(guest, '1+2'), 3);
    assert.equal(await runEval(guest, 'document.title'), 'Eval Fixture');
    assert.equal(await runEval(guest, "(()=>{const p=document.getElementById('panel');p.scrollTop=120;return p.scrollTop;})()"), 120);
    // CSP fixture: nested eval() is refused, fallback runs directly — success
    // values still work, but page error text is lost on CSP-locked sites.
    await assert.rejects(() => runEval(guest, 'throw new Error("boom")'), /Script failed|boom/);
    await assert.rejects(() => runEval(guest, '(()=>new Promise(r=>setTimeout(r,5000)))()', 300), /timed out/);
    const big = await runEval(guest, "'x'.repeat(200000)");
    assert.equal(typeof big, 'string');
    assert.ok(big.length >= 100000, 'long string result passes through under cap check');

    // setFiles: real temp file lands on the input and fires change
    const tmp = path.join(os.tmpdir(), `tv-eval-test-${process.pid}.txt`);
    fs.writeFileSync(tmp, 'hello drawio');
    try {
      const res = await setFilesOnGuest(guest, [tmp]);
      assert.deepEqual(res, { set: 1, selector: 'input[type="file"]' });
      const names = await runEval(guest, 'window.changed');
      assert.deepEqual(names, [path.basename(tmp)]);
      const inputName = await runEval(guest, "document.getElementById('f').files[0].name");
      assert.equal(inputName, path.basename(tmp));
      await assert.rejects(() => setFilesOnGuest(guest, [tmp], '#nope'), /No file input matches/);
      assert.equal(guest.debugger.isAttached(), false, 'debugger detached after setFiles');
    } finally { fs.rmSync(tmp, { force: true }); }

    console.log('test-browser-eval: OK');
  } finally {
    clearTimeout(timer);
    app.quit();
  }
}).catch(err => { console.error(err); app.exit(1); });
