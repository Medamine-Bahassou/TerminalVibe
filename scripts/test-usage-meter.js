// The composer's usage meter (context + plan in one button) and its details card. Run: node scripts/test-usage-meter.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '..', 'app.js'), 'utf8');
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
let onClick = null;
const opened = [];
const threadSettings = { usageDisplay: 'consumed' };
const context = vm.createContext({ Date, Math, Object, JSON, Array, threadSettings, escHtml: esc, procIconHtml: bin => `<img data-bin="${bin}">`, _usageAt: 0,
  _skillPop: null, document: { addEventListener: (type, fn) => { if (type === 'click') onClick = fn; } } });
// openChipPop stub: records the call and acts as the open card (_skillPop) until closed.
context.openChipPop = (anchor, label, html, opts) => {
  const pop = { addEventListener() {}, classList: { contains: () => false }, querySelector: () => null };
  opened.push({ anchor, label, html, opts });
  context._skillPop = { anchor, pop, close: () => { context._skillPop = null; } };
  return pop;
};
vm.runInContext(slice('  const fmtLeft =', '  const usageCacheKey'), context);
vm.runInContext(slice('  function syncContextRing(', '  // Right-click the composer'), context);
vm.runInContext(slice('  const usageRemaining =', '  const usageProviderIds'), context);

const el = () => {
  const props = {}, classes = new Set(), attrs = {};
  return { dataset: {}, hidden: true, props, attrs, classes,
    style: { setProperty: (k, v) => { props[k] = v; } },
    classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    setAttribute: (k, v) => { attrs[k] = v; } };
};
const ctx = { used: 84000, max: 200000, model: 'claude-opus-4-5',
  last: { input: 1200, cacheWrite: 1900, cacheRead: 80000, output: 900 },
  session: { input: 41000, cacheWrite: 220000, cacheRead: 1900000, output: 18000, cost: 1.84 } };
const now = Date.now();
const plan = { name: 'Claude Code', bin: 'claude', plan: 'max',
  windows: [{ label: '5-hour', used: 61, resetsAt: now + 134 * 60000, mins: 300 }, { label: 'Weekly', used: 23, resetsAt: now + 2 * 1440 * 60000, mins: 10080 }] };

// Compact: offered only for the agents that can.
assert.ok(!context.usageCardHtml(ctx, 42, plan).includes('data-act="compact"'));
assert.ok(context.usageCardHtml({ ...ctx, compact: true }, 42, null).includes('data-act="compact"'));

// Nothing known: hidden.
const a = el();
context.syncContextRing(a, null);
assert.equal(a.hidden, true);

// No count yet (new chat): an empty context row, even without a plan (OpenCode).
context.syncContextRing(a, null, true);
assert.equal(a.hidden, false);
assert.equal(a.props['--ctx-cells'], 0);
assert.ok(a.classes.has('no-plan') && !a.classes.has('no-ctx'));
assert.equal(a.dataset.tip, 'Context: counted at the next reply');
assert.ok(a._cardHtml.includes('Context window') && !/NaN|0 \/ 0/.test(a._cardHtml + a.attrs['aria-label']));

// Context only: one row (plan row hidden), card has only the context column.
context.syncContextRing(a, ctx);
assert.equal(a.hidden, false);
assert.equal(a.props['--ctx-cells'], 3); // 42% of 8 cells
assert.ok(a.classes.has('no-plan') && !a.classes.has('no-ctx'));
assert.equal(a.dataset.tip, 'Context 42%');
let html = a._cardHtml;
assert.equal((html.match(/class="uc-col"/g) || []).length, 1);
assert.ok(html.includes('84k / 200k') && html.includes('116k') && html.includes('$1.84') && html.includes('claude-opus-4-5'));
// 24 cells: 10 used (42%) = 1 new + 1 output (any use shows a cell) + 8 cached, then 14 free.
const kinds = [...html.matchAll(/<i(?: class="(\w+)")?><\/i>/g)].map(m => m[1] || '');
assert.equal(kinds.length, 24);
assert.equal(kinds.filter(k => k === 'cached').length, 8);
assert.equal(kinds.filter(k => k === 'new').length, 1);
assert.equal(kinds.filter(k => k === 'out').length, 1);
assert.equal(kinds.filter(k => !k).length, 14);
assert.ok(!html.includes('uc-foot'), 'no "Updated" line without plan data');

// Plan added (synced from another place): both rows, two columns, pace marks, escaped email, plan name.
vm.runInContext(`_usageAt = ${now - 3 * 60000}`, context);
context.setUsageMeter(a, 'meterPlan', plan);
assert.equal(a.props['--plan-cells'], 5); // 61% of 8
assert.ok(!a.classes.has('no-plan') && !a.classes.has('warm'));
assert.equal(a.props['--heat'], '0.00');
html = a._cardHtml;
assert.equal((html.match(/class="uc-col"/g) || []).length, 2);
assert.equal((html.match(/uc-pace/g) || []).length, 2);
assert.ok(/left:55\.\d%/.test(html), 'pace of the 5-hour window: 2h14m left of 5h = 55% elapsed');
assert.ok(html.includes('Ahead of pace') && html.includes('Under pace'));
assert.ok(!html.includes('uc-email'), 'no email in the card');
assert.equal(a.dataset.tip, 'Context 42% · 5-hour 61% · Weekly 23%');
assert.ok(html.includes('>Max<'));
assert.ok(html.includes('Updated 3 min ago'));
assert.match(a.attrs['aria-label'], /^Context: 84k of 200k tokens \(42%\), Claude Code usage: 5-hour 61% used$/);

// Remaining mode: number, cells and pace mark flip; pace wording and heat stay on usage.
threadSettings.usageDisplay = 'remaining';
context.setUsageMeter(a, 'meterPlan', plan);
assert.equal(a.props['--plan-cells'], 3); // 39% of 8
assert.ok(a._cardHtml.includes('>39% left<') && a._cardHtml.includes('>77% left<'));
assert.ok(/left:44\.\d%/.test(a._cardHtml), 'pace mark mirrored: 45% of the 5-hour window should remain now');
assert.ok(a._cardHtml.includes('Ahead of pace'));
assert.equal(a.dataset.tip, 'Context 42% · 5-hour 39% left · Weekly 77% left');
assert.match(a.attrs['aria-label'], /5-hour 39% left$/);
threadSettings.usageDisplay = 'consumed';

// Near the limit: red.
context.setUsageMeter(a, 'meterPlan', { ...plan, windows: [{ label: '5-hour', used: 93 }] });
assert.ok(a.classes.has('warm'));
assert.equal(a.props['--heat'], '1.00'); // red from 90% on
assert.ok(a._cardHtml.includes('uc-win warm" style="--heat:1.00"'));
// The warning color builds up gradually from 70%: none below, halfway (orange) at 80%.
for (const [used, heat, warm] of [[69, '0.00', false], [70, '0.00', true], [75, '0.25', true], [80, '0.50', true], [89, '0.95', true], [100, '1.00', true]]) {
  context.setUsageMeter(a, 'meterPlan', { ...plan, windows: [{ label: '5-hour', used }] });
  assert.equal(String(a.props['--heat']), heat, `heat at ${used}%`);
  assert.equal(a.classes.has('warm'), warm, `warm at ${used}%`);
}
context.setUsageMeter(a, 'meterPlan', { ...plan, windows: [{ label: '5-hour', used: 93 }] });
assert.ok(!a._cardHtml.includes('uc-pace'), 'no pace mark without a window length');

// Context gone (new chat): the plan row alone, one column.
context.syncContextRing(a, null);
assert.ok(a.classes.has('no-ctx') && !a.hidden);
assert.equal((a._cardHtml.match(/class="uc-col"/g) || []).length, 1);

// Codex: no cost, no session cost line value.
const b = el();
context.syncContextRing(b, { used: 50000, max: 258000, last: { input: 2000, cacheWrite: 0, cacheRead: 48000, output: 500 }, session: { input: 1, cacheWrite: 0, cacheRead: 1, output: 1, cost: null } });
assert.ok(b._cardHtml.includes('3 tokens<') && !b._cardHtml.includes('$'));

// A click opens the card as a real popover (stays open while the chat scrolls); a second click closes it.
const click = target => onClick({ target: { closest: () => target } });
a.removeAttribute = k => { delete a.attrs[k]; };
click(a);
assert.equal(opened.length, 1);
assert.equal(opened[0].html, a._cardHtml);
assert.deepEqual({ ...opened[0].opts }, { cls: 'uc-pop', stay: true });
assert.equal(a.attrs['aria-expanded'], 'true');
assert.ok(a._cardHtml.includes('data-act="refresh"') && a._cardHtml.includes('data-act="usage"'));
// Live data while open: the open card is rebuilt.
const pop = context._skillPop.pop;
context.setUsageMeter(a, 'meterPlan', { ...plan, windows: [{ label: '5-hour', used: 70 }] });
assert.equal(pop.innerHTML, a._cardHtml);
click(a);
assert.equal(context._skillPop, null);
assert.ok(!('aria-expanded' in a.attrs));
// Data gone while open: the card closes with the meter.
click(a);
context.setUsageMeter(a, 'meterPlan', null);
assert.equal(context._skillPop, null);
assert.ok(a.hidden);

console.log('usage meter ok');
