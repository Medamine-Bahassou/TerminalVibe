// git:turn-diff keeps one file per diff (no eviction), moves the old turn-diffs.json over, and runs at most 3 gits at once.
const fs = require('fs'), path = require('path'), os = require('os'), assert = require('assert');
const source = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
const block = source.slice(source.indexOf('const turnDiffDir ='), source.indexOf('// Undo a turn:'));
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-turn-diffs-'));
const tree = c => c.repeat(40);
const legacyKey = `${path.resolve('/repo')}\0${tree('a')}..${tree('b')}`;
fs.writeFileSync(path.join(userData, 'turn-diffs.json'), JSON.stringify({ [legacyKey]: [{ path: 'old.txt' }] }));
let handler, running = 0, peak = 0, calls = 0;
const app = { getPath: () => userData };
const ipcMain = { handle: (_name, fn) => { handler = fn; } };
const turnDiff = async (_cwd, from) => {
  calls++; running++; peak = Math.max(peak, running);
  await new Promise(r => setTimeout(r, 20));
  running--;
  return [{ path: from.slice(0, 1) + '.txt' }];
};
new Function('fs', 'path', 'app', 'ipcMain', 'turnDiff', 'require', block)(fs, path, app, ipcMain, turnDiff, require);
(async () => {
  assert.deepStrictEqual(await handler(null, '/repo', tree('a'), tree('b')), [{ path: 'old.txt' }], 'old cache entry lost');
  assert.ok(!fs.existsSync(path.join(userData, 'turn-diffs.json')), 'old cache file not removed');
  assert.strictEqual(calls, 0, 'a cached diff ran git');
  const ids = '0123456789'.split('');
  await Promise.all(ids.map(c => handler(null, '/repo', tree(c), tree('f'))));
  assert.strictEqual(calls, 10);
  assert.ok(peak <= 3, `ran ${peak} gits at once`);
  await new Promise(r => setTimeout(r, 50)); // writes are not awaited by the handler
  assert.deepStrictEqual(await handler(null, '/repo', tree('5'), tree('f')), [{ path: '5.txt' }]);
  assert.strictEqual(calls, 10, 'a stored diff ran git again');
  assert.strictEqual(await handler(null, '/repo', 'HEAD', tree('f')), null, 'accepted a non-tree id');
  fs.rmSync(userData, { recursive: true, force: true });
  console.log('PASS: turn diffs are kept one file per diff, migrated from turn-diffs.json, and run 3 at a time');
})().catch(e => { console.error(e); process.exit(1); });
