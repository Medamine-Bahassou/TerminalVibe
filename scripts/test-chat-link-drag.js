// A chat link drags out like a browser link: the real URL as uri-list/plain (the anchor's href="#" is a
// placeholder), an <a> as HTML, and a file link's plain text as its resolved path. Dragging a selection
// that includes the link still drags the selection, not the link.
const fs = require('node:fs'), path = require('node:path');
if (!process.versions.electron) {
  const r = require('node:child_process').spawnSync(require('electron'), [__filename, '--no-sandbox'], { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '' } });
  process.exit(r.status ?? 1);
}
const { app, BrowserWindow } = require('electron');
const timer = setTimeout(() => app.exit(1), 15000);
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false }); await win.loadURL('about:blank');
  const source = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  const drag = source.slice(source.indexOf('  // Dragging a chat link out,'), source.indexOf('  // A sent @path chip is drawn as typed;'));
  const linkPath = source.slice(source.indexOf('  function chatLinkPath('), source.indexOf('  const thrInput ='));
  console.log(await win.webContents.executeJavaScript(`(async () => {
    const check = (ok, message) => { if (!ok) throw Error(message); };
    const escHtml = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    document.body.innerHTML = '<div id="sbr-thread"><div id="sbr-thread-flow"><div class="thr-msg-text">'
      + '<a href="#" class="thr-link" draggable="true" data-href="https://example.com/a?x=1&amp;y=2" title="https://example.com/a?x=1&y=2"><span class="thr-link-lead">T3 Code docs — Activity log</span></a> '
      + '<a href="#" class="thr-link" draggable="true" data-href="src/app.js:12">app.js</a> '
      + '<a href="#" class="thr-link" draggable="true" data-href="file:///home/user/proj/README.md">README.md</a> '
      + '<a class="oui-item-title" href="https://example.org/page" draggable="true">1. Example</a> '
      + '<span class="plain">plain</span></div></div>'
      + '<button type="button" class="thr-link" draggable="true" data-href="http://localhost:6969">http://localhost:6969</button></div>';
    const thrPage = document.getElementById('sbr-thread');
    const onThreadPage = (type, listener) => thrPage.addEventListener(type, listener);
    const terminalBackendPlatform = 'linux';
    const curChat = () => null;
    const chatCwd = () => '/home/user/proj';
    ${linkPath}
    ${drag}
    const startDrag = el => {
      const transfer = new DataTransfer();
      try { transfer.setDragImage = () => { }; } catch { }
      const ev = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: 5, clientY: 5 });
      el.dispatchEvent(ev);
      return { ev, transfer };
    };
    const links = thrPage.querySelectorAll('.thr-link[data-href]');
    check([...links].every(a => a.draggable), 'Chat links must be draggable elements');
    let { ev, transfer } = startDrag(links[0]);
    check(!ev.defaultPrevented, 'A link drag must not be cancelled');
    check(transfer.getData('text/uri-list') === 'https://example.com/a?x=1&y=2' && transfer.getData('text/plain') === 'https://example.com/a?x=1&y=2', 'A web link must drag its real URL, not #: ' + transfer.getData('text/uri-list'));
    check(transfer.getData('text/html') === '<a href="https://example.com/a?x=1&amp;y=2">T3 Code docs — Activity log</a>', 'A web link must drag as an <a>: ' + transfer.getData('text/html'));
    // (effectAllowed is set to 'all' in the handler, but Chromium ignores it on a synthetic DataTransfer outside a real drag.)
    ({ transfer } = startDrag(links[1]));
    check(transfer.getData('text/plain') === '/home/user/proj/src/app.js:12' && transfer.getData('text/uri-list') === 'file:///home/user/proj/src/app.js', 'A relative file link must drag its resolved path + file URL: ' + transfer.getData('text/plain') + ' / ' + transfer.getData('text/uri-list'));
    ({ transfer } = startDrag(links[2]));
    check(transfer.getData('text/plain') === '/home/user/proj/README.md' && transfer.getData('text/uri-list') === 'file:///home/user/proj/README.md', 'A file:// link must drag its path + file URL: ' + transfer.getData('text/plain'));
    ({ transfer } = startDrag(thrPage.querySelector('.oui-item-title')));
    check(transfer.getData('text/uri-list') === 'https://example.org/page' && transfer.getData('text/plain') === 'https://example.org/page', 'An OpenUI link must drag its real href: ' + transfer.getData('text/uri-list'));
    ({ transfer } = startDrag(thrPage.querySelector('button.thr-link')));
    check(transfer.getData('text/uri-list') === 'http://localhost:6969', 'A running-process URL must drag: ' + transfer.getData('text/uri-list'));
    const range = document.createRange(); range.selectNodeContents(links[0]);
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range);
    ({ transfer } = startDrag(links[0]));
    check(transfer.getData('text/uri-list') === '' && transfer.getData('text/plain') === '', 'Dragging a selection that covers the link must stay a text drag');
    sel.removeAllRanges();
    ({ transfer } = startDrag(thrPage.querySelector('.plain')));
    check(transfer.getData('text/plain') === '', 'Plain text must not gain link data');
    return 'PASS: chat links drag their real URL/file path (uri-list, plain and HTML), selections stay text drags, and plain text is untouched.';
  })()`)); clearTimeout(timer); app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
