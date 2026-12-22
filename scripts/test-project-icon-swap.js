// A project icon that arrives after a menu or picker was drawn replaces that menu's stand-in folder icon.
const assert = require('assert/strict'), fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); assert(i >= 0 && j > i, a); return src.slice(i, j); };
(async () => {
  let arrive;
  const onScreen = [];
  const window = { electronAPI: { projectIcon: () => new Promise(r => { arrive = r; }) } };
  const document = { querySelectorAll: () => onScreen };
  const { chatFolderIcon, projectIconHtml } = new Function('window', 'document', 'renderThreadsSidebar', 'chatFolderName', 'escHtml',
    cut('function chatFolderIcon(', 'function setChatCwd(') + cut('const _projIcons = new Map()', 'function setThreadsProject(')
    + 'return { chatFolderIcon, projectIconHtml };')(window, document, () => {}, () => 'x', s => String(s ?? ''));
  const draw = html => { const el = { dataset: { projIcon: html.match(/data-proj-icon="([^"]*)"/)?.[1] }, outerHTML: html }; onScreen.push(el); return el; };
  const picker = draw(projectIconHtml('/a')), menu = draw(chatFolderIcon('/a', true)), other = draw(chatFolderIcon('/b'));
  arrive('data:image/png;base64,AA');
  await new Promise(r => setImmediate(r));
  assert.match(picker.outerHTML, /^<img/);
  assert.match(menu.outerHTML, /^<img/);
  assert.match(other.outerHTML, /^<i /);
  console.log('PASS: late project icons replace their stand-ins');
})();
