#!/usr/bin/env node
/**
 * Builds vendor/lucide/{icons.css,lucide.woff2}: the Lucide icon font plus
 * `ph ph-<name>` classes. The app (and saved workspace icon refs)
 * name icons with the old Phosphor class names, so each one is aliased here to
 * a Lucide glyph.
 *
 * Add an icon: map its name below (value = Lucide name, see
 * node_modules/lucide-static/icons/). An unmapped `ph-x` renders nothing.
 */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'node_modules', 'lucide-static', 'font');
const out = path.join(root, 'vendor', 'lucide');

const PH_TO_LUCIDE = {
  'activity': 'activity', 'archive': 'archive','square-activity': 'square-activity', 'panel-bottom': 'panel-bottom', 'list': 'list', 'layout-dashboard': 'layout-dashboard', 'arrow-bend-down-right': 'corner-down-right', 'arrow-bend-up-left': 'corner-up-left', 'reply': 'reply',
  'arrow-circle-up': 'circle-arrow-up', 'download-simple': 'download', 'arrow-clockwise': 'rotate-cw', 'arrow-counter-clockwise': 'rotate-ccw',
  'arrow-elbow-up-right': 'corner-up-right', 'arrow-left': 'arrow-left', 'arrow-line-right': 'arrow-right-to-line',
  'arrow-right': 'arrow-right', 'arrows-clockwise': 'refresh-cw', 'arrows-down-up': 'arrow-down-up',
  'arrows-left-right': 'arrow-left-right', 'arrows-out': 'expand', 'arrow-square-out': 'external-link',
  'arrow-up': 'arrow-up', 'arrow-up-right': 'arrow-up-right', 'arrow-u-up-left': 'undo-2', 'arrow-u-up-right': 'redo-2', 'at': 'at-sign',
  'cursor': 'mouse-pointer-2', 'highlighter': 'highlighter', 'line-segment': 'slash',
  'brackets-curly': 'braces', 'brain': 'brain', 'browser': 'app-window', 'browsers': 'app-window',
  'caret-double-down': 'chevrons-down', 'caret-double-up': 'chevrons-up', 'caret-down': 'chevron-down', 'arrows-in-line-vertical': 'chevrons-down-up',
  'caret-right': 'chevron-right', 'caret-up': 'chevron-up', 'caret-left': 'chevron-left',
  'chart-bar': 'chart-column', 'chat-circle-dots': 'message-circle-more', 'chat-circle-plus': 'message-circle-plus', 'git-diff': 'file-diff', 'chat-circle-text': 'message-circle',
  'chats-circle': 'messages-square', 'check': 'check', 'check-circle': 'circle-check', 'circle': 'circle',
  'circle-dot': 'circle-dot', 'circle-half': 'contrast', 'circle-notch': 'loader-circle',
  'clipboard-text': 'clipboard-list', 'clock': 'clock', 'clock-counter-clockwise': 'history', 'cloud': 'cloud',
  'code': 'code', 'columns': 'columns-2', 'copy': 'copy', 'corners-in': 'minimize', 'corners-out': 'maximize',
  'dot': 'dot', 'dots-three': 'ellipsis', 'dots-three-vertical': 'ellipsis-vertical', 'eraser': 'eraser',
  'eye': 'eye', 'eye-slash': 'eye-off', 'faders-horizontal': 'sliders-horizontal', 'flip-horizontal': 'flip-vertical-2',
  'file': 'file', 'file-archive': 'file-archive', 'file-audio': 'file-audio', 'file-c': 'file-code', 'file-code': 'file-code',
  'file-cs': 'file-code', 'file-diff': 'file-diff', 'file-doc': 'file-text', 'file-env': 'file-cog', 'file-go': 'file-code',
  'file-java': 'file-code', 'file-json': 'file-json', 'file-php': 'file-code', 'file-ppt': 'file-text', 'file-rb': 'file-code',
  'file-sh': 'file-terminal', 'file-svelte': 'file-code', 'file-video': 'file-video', 'file-xls': 'file-spreadsheet', 'file-xml': 'file-code', 'file-yml': 'file-cog',
  'file-cpp': 'file-code', 'file-css': 'file-code', 'file-csv': 'file-spreadsheet', 'file-html': 'file-code',
  'file-image': 'file-image', 'file-ini': 'file-cog', 'file-jpg': 'file-image', 'file-js': 'file-code',
  'file-jsx': 'file-code', 'file-md': 'file-text', 'file-pdf': 'file-text', 'file-png': 'file-image',
  'file-py': 'file-code', 'file-rs': 'file-code', 'file-sql': 'file-database', 'file-svg': 'file-image',
  'file-text': 'file-text', 'file-ts': 'file-code', 'file-tsx': 'file-code', 'file-txt': 'file-text',
  'file-vue': 'file-code', 'folder': 'folder', 'folder-minus': 'folder-minus', 'folder-open': 'folder-open',
  'folder-plus': 'folder-plus', 'folders': 'folders', 'folder-simple': 'folder', 'folder-simple-plus': 'folder-plus', 'folder-git': 'folder-git',
  'funnel-simple': 'list-filter', 'gauge': 'gauge', 'gear': 'settings', 'gear-six': 'settings',
  'git-branch': 'git-branch', 'git-commit': 'git-commit-horizontal', 'git-fork': 'git-fork', 'git-merge': 'git-merge',
  'git-pull-request': 'git-pull-request', 'globe': 'globe', 'globe-hemisphere-west': 'earth', 'hammer': 'hammer',
  'hand-pointing': 'pointer', 'hand-wave': 'hand', 'hard-drives': 'hard-drive', 'image': 'image', 'image-broken': 'image-off',
  'infinity': 'infinity', 'info': 'info', 'keyboard': 'keyboard', 'lightning': 'zap', 'linux-logo': 'terminal',
  'list-checks': 'list-checks', 'lock': 'lock', 'lock-simple': 'lock', 'lock-simple-open': 'lock-open',
  'magic-wand': 'wand-sparkles', 'magnifying-glass': 'search', 'magnifying-glass-minus': 'zoom-out',
  'magnifying-glass-plus': 'zoom-in', 'minus-circle': 'circle-minus', 'note-pencil': 'square-pen',
  'open-ai-logo': 'bot', 'paperclip': 'paperclip', 'microphone': 'mic', 'pause': 'pause', 'pencil-simple': 'pencil',
  'pencil-simple-line': 'pen-line', 'play': 'play', 'plus': 'plus', 'push-pin': 'pin', 'push-pin-simple': 'pin',
  'push-pin-slash': 'pin-off', 'puzzle-piece': 'puzzle', 'quotes': 'quote', 'robot': 'bot', 'rows': 'rows-2',
  'selection': 'square-dashed', 'selection-all': 'square-dashed-mouse-pointer', 'server': 'server', 'shield': 'shield',
  'shield-slash': 'shield-off', 'sidebar-simple': 'panel-left', 'sidebar-right': 'panel-right', 'panel-right-open': 'panel-right-open', 'panel-right-close': 'panel-right-close', 'picture-in-picture': 'picture-in-picture-2', 'dots-six': 'grip-horizontal', 'dots-six-vertical': 'grip-vertical','shapes': 'shapes', 'arrow-square-in': 'square-arrow-down-left', 'sign-in': 'log-in',
  'sliders-horizontal': 'sliders-horizontal', 'sort-ascending': 'arrow-up-narrow-wide',
  'sort-descending': 'arrow-down-wide-narrow', 'sparkle': 'sparkle', 'speaker-high': 'volume-2', 'speaker-x': 'volume-x', 'square': 'square', 'square-dashed-mouse-pointer': 'square-dashed-mouse-pointer',
  'squares-four': 'layout-grid', 'square-split-horizontal': 'columns-2', 'square-split-vertical': 'rows-2',
  'stack': 'layers', 'desktop': 'monitor','star': 'star', 'stop': 'square', 'question': 'circle-help', 'stop-circle': 'circle-stop', 'sun': 'sun',
  'terminal': 'terminal', 'terminal-window': 'square-terminal', 'text-aa': 'type', 'text-t': 'type',
  'timer': 'timer', 'trash': 'trash-2', 'trend-down': 'trending-down', 'trend-up': 'trending-up', 'user': 'user',
  'user-circle': 'circle-user', 'users': 'users', 'user-switch': 'user-round-cog', 'warning': 'triangle-alert',
  'warning-circle': 'circle-alert', 'wrench': 'wrench', 'x': 'x', 'x-circle': 'circle-x', 'x-square': 'square-x',
};

const codepoints = JSON.parse(fs.readFileSync(path.join(src, 'codepoints.json'), 'utf8'));
const glyph = name => {
  const cp = codepoints[name];
  if (cp == null) throw new Error(`[icons] unknown Lucide icon: ${name}`);
  return `"\\${cp.toString(16)}"`;
};

// Extension-specific document glyphs: Lucide's 24x24 folded-page outline + bold label in currentColor.
const FILE_BADGES = {
  'file-js': 'JS', 'file-jsx': 'JSX', 'file-ts': 'TS', 'file-tsx': 'TSX',
  'file-html': 'HTML', 'file-xml': 'XML', 'file-css': 'CSS', 'file-md': 'MD',
  'file-json': 'JSON', 'file-yml': 'YML', 'file-env': 'ENV',
  'file-py': 'PY', 'file-rs': 'RS', 'file-go': 'GO', 'file-c': 'C', 'file-cpp': 'C++', 'file-cs': 'C#',
  'file-java': 'JAVA', 'file-rb': 'RB', 'file-php': 'PHP', 'file-sh': 'SH',
  'file-vue': 'VUE', 'file-svelte': 'SVL', 'file-sql': 'SQL', 'file-txt': 'TXT',
  'file-pdf': 'PDF', 'file-xls': 'XLS', 'file-csv': 'CSV', 'file-doc': 'DOC', 'file-ppt': 'PPT',
  'file-svg': 'SVG', 'file-archive': 'ZIP',
};
const badgeMask = label => {
  const fs = label.length >= 4 ? 5.2 : label.length === 3 ? 6.6 : 7.6;
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'><path d='M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6' fill='none' stroke='#000' stroke-width='1.85' stroke-linecap='round' stroke-linejoin='round'/><text x='12' y='17.6' text-anchor='middle' font-family='system-ui,sans-serif' font-size='${fs}' font-weight='800' fill='#000'>${label}</text></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
};
const badgeSelectors = Object.keys(FILE_BADGES).map(k => `.ph-${k}`).join(', ');

fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(path.join(src, 'lucide.woff2'), path.join(out, 'lucide.woff2'));
const css = [
  '/* Generated by scripts/build-icons.js — do not edit. */',
  '@font-face { font-family:"lucide"; src:url("lucide.woff2") format("woff2"); font-display:block; }',
  '.ph { font-family:"lucide" !important; font-style:normal; font-weight:normal;',
  '  speak:never; font-variant:normal; text-transform:none; line-height:1; display:inline-block;',
  '  -webkit-font-smoothing:antialiased; -moz-osx-font-smoothing:grayscale; }',
  ...Object.entries(PH_TO_LUCIDE).map(([ph, lu]) => `.ph-${ph}::before { content:${glyph(lu)}; }`),
  `i.ph:is(${badgeSelectors})::before { content:"" !important; display:inline-block; width:1em; height:1em; vertical-align:-0.125em; background-color:currentColor; -webkit-mask:var(--ft-glyph) center / contain no-repeat; mask:var(--ft-glyph) center / contain no-repeat; mask-mode:alpha; }`,
  ...Object.entries(FILE_BADGES).map(([k, lbl]) => `i.ph.ph-${k} { --ft-glyph:${badgeMask(lbl)}; }`),
].join('\n') + '\n';
fs.writeFileSync(path.join(out, 'icons.css'), css);
// Every Lucide icon's codepoint, for the workspace icon picker (loaded on demand, not at launch).
fs.writeFileSync(path.join(out, 'names.js'), `window.LUCIDE_CODEPOINTS=${JSON.stringify(codepoints)};\n`);
console.log(`[icons] ${Object.keys(PH_TO_LUCIDE).length} aliases → vendor/lucide/icons.css`);

module.exports = { PH_TO_LUCIDE };
