// OpenUI (openui.js + openui-lib.mjs) without a DOM: fence detection, the sent answers, the action/form-state shape
// openui.js relies on from lang-core's runtime, and the generated prompt being current.
const assert = require('assert');
const core = require('@openuidev/lang-core');
const runtime = require('@openuidev/lang-core/runtime');
const { library } = require('../openui-lib.mjs'); // require(esm): Node 22.12+
global.window = { OpenUI: { ...core, ...runtime, library } };
require('../openui.js');
const { isProgram, answer } = window.OpenUIView;

const form = `root = Card([h, f])
h = CardHeader("Deploy")
f = Form("deploy", btns, [fc])
fc = FormControl("Environment", Select("env", [SelectItem("prod", "Production")], "Pick", {required: true}))
btns = Buttons([Button("Deploy", @ToAssistant("Deploy it", {id: 7}), "primary")])`;
assert.ok(isProgram(form));
assert.ok(isProgram('root = Card([TextContent("hi")])'));
assert.ok(!isProgram('const x = 1;'), 'not OpenUI Lang');
assert.ok(!isProgram('{"version":"1.0"}'), 'JSON');
assert.ok(!isProgram(''), 'empty');

// What openui.js's onAction reads: the event type, its message and context, and the form state as {form: {name: {value}}}.
(async () => {
  const events = [];
  const rt = runtime.createRendererRuntime({ library, callbacks: () => ({ onAction: e => events.push(e), onError: () => {} }) });
  rt.mount();
  const { view, tree } = rt.render(form, false);
  rt.commit();
  view.setFieldValue('deploy', 'Select', 'env', 'prod', false);
  assert.strictEqual(view.getFieldValue('deploy', 'env'), 'prod');
  const btn = tree.root.props.children[1].props.buttons.props.buttons[0];
  await view.triggerAction(btn.props.label, 'deploy', btn.props.action);
  assert.strictEqual(events.length, 1);
  const [e] = events;
  assert.strictEqual(e.type, 'continue_conversation');
  assert.strictEqual(e.humanFriendlyMessage, 'Deploy it');
  assert.deepStrictEqual(e.params.context, { id: 7 });
  assert.strictEqual(e.formName, 'deploy');
  assert.strictEqual(e.formState.deploy.env.value, 'prod');
  const rules = core.parseStructuredRules({ required: true });
  assert.ok(core.validate('', rules), 'required fails on empty');
  assert.strictEqual(core.validate('x', rules), undefined);

  // A sent block reads as its answers; without them, the values; then the context.
  assert.deepStrictEqual(answer(JSON.stringify({ form: 'deploy', values: { env: 'prod' }, answers: [['Environment', 'Production']] })), [['Environment', 'Production']]);
  assert.deepStrictEqual(answer(JSON.stringify({ form: 'f', values: { tags: ['a', 'b'], empty: '' } })), [['tags', 'a, b']]);
  assert.deepStrictEqual(answer(JSON.stringify({ form: null, values: {}, answers: [], context: { orderId: 42 } })), [['orderId', '42']]);
  assert.strictEqual(answer('not json'), null);

  // A program using the whole chat library (card blocks, extra charts, switches, option cards, carousel…) parses cleanly.
  const sample = require('fs').readFileSync(require('path').join(__dirname, 'openui-sample.txt'), 'utf8');
  const parsed = core.createParser(library.toJSONSchema(), library.root).parse(sample);
  assert.deepStrictEqual(parsed.meta.errors.map(e => e.message), [], 'sample program parses');
  assert.deepStrictEqual(parsed.meta.unresolved, []);
  const used = new Set(sample.match(/\b[A-Z]\w*(?=\()/g));
  for (const name of ['OverviewCardBlock', 'CompositeCardBlock', 'VisualCardBlock', 'EditableTable', 'ScatterChart', 'RadarChart', 'SwitchGroup', 'OptionCards', 'Carousel', 'SectionBlock'])
    assert.ok(used.has(name), `sample uses ${name}`);

  // The committed prompt (electron/openui-prompt.js) is current: the guide has every signature, the brief names every
  // component but the parts that only live inside another (items, points). Rerun scripts/build-openui.js when it fails.
  const { OPENUI_BRIEF, OPENUI_GUIDE } = require('../electron/openui-prompt.js');
  for (const name of Object.keys(library.components)) {
    assert.ok(OPENUI_GUIDE.includes(`\n${name}(`), `guide misses ${name}: run node scripts/build-openui.js`);
    if (!/Item$|^(Point|ScatterSeries|OptionCard)$/.test(name) || /^(SelectItem|CheckBoxItem|RadioItem|ChipItem|ListItem|FollowUpItem|TabItem|StepsItem)$/.test(name))
      assert.ok(new RegExp(`\\b${name}\\b`).test(OPENUI_BRIEF), `brief misses ${name}: run node scripts/build-openui.js`);
  }
  assert.ok(OPENUI_BRIEF.length < 3650, 'brief fits the MCP instructions');
  assert.ok(OPENUI_GUIDE.includes('```openui'), 'guide shows the fence');
  console.log('openui: ok');
})().catch(e => { console.error(e); process.exit(1); });
