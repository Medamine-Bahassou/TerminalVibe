// OpenUI (https://github.com/thesysdev/openui): bundles lang-core's parser/runtime plus our component library
// (openui-lib.mjs) into vendor/openui.min.js (global OpenUI, used by openui.js), and writes the agent prompt that
// library.prompt() generates into electron/openui-prompt.js (committed: the main process and delegate-mcp.js load it
// without node_modules). Run by build-dist.js; run it alone after editing openui-lib.mjs.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
require('esbuild').buildSync({
  stdin: {
    contents: "export * from '@openuidev/lang-core'; export { createRendererRuntime, rendersSame } from '@openuidev/lang-core/runtime';"
      + " export { library } from './openui-lib.mjs';",
    resolveDir: root, loader: 'js',
  },
  bundle: true, minify: true, format: 'iife', globalName: 'OpenUI', legalComments: 'none',
  outfile: path.join(root, 'vendor', 'openui.min.js'),
});

const { library } = require('../openui-lib.mjs'); // require(esm): Node 22.12+

// The fenced-block framing replaces OpenUI's "your entire response is openui-lang" preamble: replies stay markdown.
const PREAMBLE = `# OpenUI in the TerminalVibe chat

The TerminalVibe chat renders OpenUI Lang (openui.com) as live UI. Without asking first, when the user wants a form, UI,
picker, buttons or chart, or when a choice, form, chart or table clearly beats prose, put an \`\`\`openui fenced block in your
reply holding one OpenUI Lang program; prose stays outside it (no HTML or JSON). Each block is a standalone UI. A pressed
@ToAssistant button or FollowUpItem sends its text plus an \`openui-action\` block (JSON: form, values, context): act on it.`;
const EXAMPLE = `\`\`\`openui
root = Card([header, form, chart, picks])
header = CardHeader("Deploy", "Pick a target")
form = Form("deploy", buttons, [fcEnv, fcNotes])
fcEnv = FormControl("Environment", env)
env = Chips("env", "single", [ChipItem("staging", "Staging"), ChipItem("prod", "Production")], {required: true}, "staging")
fcNotes = FormControl("Notes", TextArea("notes", "Anything to know?", 3))
buttons = Buttons([Button("Deploy", @ToAssistant("Deploy with these settings"), "primary")])
chart = BarChart(["Mon", "Tue", "Wed"], [Series("Builds", [12, 9, 15]), Series("Failures", [1, 0, 2])], "grouped")
picks = RecommendationList([r1])
r1 = Recommendation("Vercel", "https://vercel.com", "Vercel dashboard", "Zero-config deploys.", "**Best for:** frontends")
\`\`\``;
const EXAMPLE_CARDS = `\`\`\`openui
root = Card([kpis, prefs])
kpis = OverviewCardBlock([k1, k2])
k1 = OverviewCardItem("builds", IconText(Icon("hammer"), "info", "m", "Builds"), MetricIndicatorInline("128", "this week", {direction: "up", value: 12}))
k2 = OverviewCardItem("fails", IconText(Icon("circle-x"), "danger", "m", "Failures"), MetricIndicatorInline("4", "this week", {direction: "down", value: 50}))
prefs = Form("prefs", Buttons([Button("Save", @ToAssistant("Save my notification settings"), "primary")]), [fcNotify])
fcNotify = FormControl("Notifications", SwitchGroup("notify", [SwitchItem("Email", "Daily summary", "email", true), SwitchItem("Slack", null, "slack")]))
\`\`\``;
const guide = library.prompt({ preamble: PREAMBLE, toolCalls: false, bindings: false, examples: [EXAMPLE, EXAMPLE_CARDS] });

// The brief rides in MCP server instructions (Claude Code keeps 4096 chars, shared with the orchestration note) and
// Codex's developer instructions: the framing, the syntax, the everyday components' signatures (no descriptions, rule
// types, quotes around enum values or long child-component unions), then the other components by name only.
const CORE = ['Card', 'CardHeader', 'TextContent', 'Callout', 'Image', 'CodeBlock', 'Table', 'Col', 'BarChart', 'LineChart', 'PieChart', 'Series',
  'Form', 'FormControl', 'Input', 'TextArea', 'Select', 'SelectItem', 'Slider', 'CheckBoxGroup', 'CheckBoxItem', 'RadioGroup', 'RadioItem',
  'Chips', 'ChipItem', 'Button', 'Buttons', 'ListBlock', 'ListItem', 'RecommendationList', 'Recommendation', 'FollowUpBlock', 'FollowUpItem',
  'Tabs', 'TabItem', 'Steps', 'StepsItem'];
const sig = name => guide.split('\n').find(l => l.startsWith(`${name}(`)).replace(/ — .*$/, '').replace(/rules\?: \{[^}]*\}/, 'rules?')
  .replace(/\((\w+ \| ){4,}\w+\)\[\]/g, 'Component[]').replace(/: ([A-Z]\w+ \| ){4,}[A-Z]\w+/g, '').replace(/: (string|number|boolean|any)(?=[,)])/g, '')
  .replace(/"([\w-]+)"(?: \| "([\w-]+)")+/g, m => m.replace(/"/g, '').replace(/ \| /g, '|')).replace(/action\?: ActionExpression/g, 'action?');
// Parts only used inside another component (OptionCard in OptionCards, Point in ScatterSeries…) come with its signature.
const PARTS = ['ScatterSeries', 'Point', 'SwitchItem', 'OptionCard', 'AccordionItem', 'SectionItem', 'SnippetCardItem', 'OverviewCardItem',
  'ContextCardItem', 'CompositeCardItem', 'VisualCardItem'];
const others = Object.keys(library.components).filter(n => !CORE.includes(n) && !PARTS.includes(n));
const brief = `${PREAMBLE}
Syntax: one \`name = Expression\` per line, \`root = Card([...])\` first; positional arguments only (no name: value), optional
ones omitted from the end; strings (enum values too) in double quotes; every name defined and reachable from root. Actions:
@ToAssistant("message", context?) and @OpenUrl("https://..."), several in Action([...]). rules: {required: true, min: 8}.
Image without src and Recommendation.imageQuery: the app searches for the picture; never invent image URLs.
${CORE.map(sig).join('\n')}
Also available (call openui_guide for their signatures before using them): ${others.join(', ')}.`;
if (brief.length > 3600) throw new Error(`openui brief is ${brief.length} chars; MCP instructions keep 4096 with the orchestration note`);

fs.writeFileSync(path.join(root, 'electron', 'openui-prompt.js'), '// Generated by scripts/build-openui.js from openui-lib.mjs: do not edit.\n'
  + `module.exports = ${JSON.stringify({ OPENUI_BRIEF: brief, OPENUI_GUIDE: guide }, null, 2)};\n`);
console.log(`[build] openui: vendor/openui.min.js, electron/openui-prompt.js (brief ${brief.length} chars, guide ${guide.length})`);
