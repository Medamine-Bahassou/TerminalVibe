// browser-input batch fence (plain node, fake webContents): a native batch runs
// back-to-back with 0ms between ops, but a URL or zoom change mid-batch stops the
// remaining coordinate ops instead of clicking stale points on the new layout.
'use strict';
const assert = require('node:assert/strict');
const { runBrowserInput } = require('../electron/browser-input');

function fakeWc(mutate) {
  const wc = {
    _url: 'https://example.test/page',
    _zoom: 1,
    events: [],
    isDestroyed: () => false,
    once: () => {},
    getURL: () => wc._url,
    getZoomFactor: () => wc._zoom,
    sendInputEvent: ev => { wc.events.push(ev); if (mutate) mutate(wc, ev); },
  };
  return wc;
}
const downs = wc => wc.events.filter(e => e.type === 'mouseDown').length;

(async () => {
  // Happy path: every op dispatched, back-to-back (fast ops carry no dwells).
  {
    const wc = fakeWc(null);
    const t0 = Date.now();
    const res = await runBrowserInput(wc, { op: 'batch', ops: [
      { op: 'click', x: 10, y: 10, fast: true },
      { op: 'click', x: 50, y: 50, fast: true },
      { op: 'click', x: 90, y: 90, fast: true },
    ] });
    assert.equal(res.count, 3);
    assert.equal(downs(wc), 3);
    assert(Date.now() - t0 < 250, 'fast batch was paced');
    console.log(' - back-to-back batch: all ops dispatched with no added delay');
  }
  // URL fence: first click navigates; the next coordinate op is refused, unsent.
  {
    const wc = fakeWc((w, ev) => { if (ev.type === 'mouseUp') w._url = 'https://example.test/next'; });
    await assert.rejects(() => runBrowserInput(wc, { op: 'batch', ops: [
      { op: 'click', x: 10, y: 10, fast: true },
      { op: 'click', x: 50, y: 50, fast: true },
    ] }), /\[batch:1\] Page URL changed during the batch/);
    assert.equal(downs(wc), 1, 'coordinate op after a mid-batch navigation was sent');
    console.log(' - URL fence: coordinate ops after a mid-batch navigation are refused');
  }
  // Zoom fence: first click zooms (ctrl+wheel handled elsewhere; simulate the
  // zoom factor changing under the batch) — same refusal for coordinate ops.
  {
    const wc = fakeWc((w, ev) => { if (ev.type === 'mouseUp') w._zoom = 1.44; });
    await assert.rejects(() => runBrowserInput(wc, { op: 'batch', ops: [
      { op: 'click', x: 10, y: 10, fast: true },
      { op: 'click', x: 50, y: 50, fast: true },
    ] }), /\[batch:1\] Page zoom changed during the batch/);
    assert.equal(downs(wc), 1, 'coordinate op after a mid-batch zoom was sent');
    console.log(' - zoom fence: coordinate ops after a mid-batch zoom are refused');
  }
  // Coordinate-free ops still run across a page change (press at the caret).
  {
    const wc = fakeWc((w, ev) => { if (ev.type === 'mouseUp') w._url = 'https://example.test/next'; });
    const res = await runBrowserInput(wc, { op: 'batch', ops: [
      { op: 'click', x: 10, y: 10, fast: true },
      { op: 'press', key: 'Escape', fast: true },
    ] });
    assert.equal(res.count, 2);
    assert(wc.events.some(e => e.type === 'keyDown' && e.keyCode === 'Escape'), 'targetless press after navigation did not run');
    console.log(' - coordinate-free ops still run after a mid-batch navigation');
  }
  console.log('PASS: browser-input batch back-to-back dispatch and URL/zoom fences.');
})().catch(error => { console.error(error); process.exitCode = 1; });
