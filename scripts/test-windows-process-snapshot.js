const assert = require('node:assert/strict');
if (process.platform !== 'win32') { console.log('SKIP: native Windows snapshot'); process.exit(0); }
const childProcess = require('node:child_process');
const realSpawn = childProcess.spawn;
const spawned = [];
let breakHelper = false;
childProcess.spawn = (file, ...rest) => {
 spawned.push(file);
 return realSpawn(breakHelper && file.endsWith('worker.exe') ? file + '.missing' : file, ...rest);
};
const file = require.resolve('../electron/windows-process-snapshot');
const hasHelper = require('node:fs').existsSync(file.replace('snapshot.js', 'worker.exe'));
let { snapshot } = require(file);
(async () => {
 const read = async () => { const output = await snapshot(); assert(output.split(/\r?\n/).some(line => line.startsWith(process.pid + ':')), 'snapshot must contain this live process'); };
 await read();
 const start = performance.now();
 for (let i = 0; i < 10; i++) await read();
 const average = (performance.now() - start) / 10;
 assert(average < 200, `warm snapshots took ${average}ms`);
 assert.equal(spawned.length, 1, 'one worker serves every snapshot');
 assert.equal(spawned[0].endsWith('worker.exe'), hasHelper, 'the Rust helper is used when it is built');
 if (hasHelper) { // the Task Manager's one-shot listings
  const { helperList } = require(file), server = require('node:net').createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  const own = require('../electron/tasks').parseWin(await helperList('tasks')).get(process.pid);
  assert(own.ppid === process.ppid && own.mem > 1e6 && own.cpu > 0 && own.start > 0 && own.command.includes('test-windows-process-snapshot'), JSON.stringify(own));
  const listener = (await require('../electron/servers').allServers()).find(s => s.port === port);
  assert.deepEqual(listener, { address: '127.0.0.1', port, pid: process.pid, process: 'node', url: `http://127.0.0.1:${port}` });
  server.close();
 }
 if (hasHelper) { // a helper that cannot start hands over to PowerShell
  delete require.cache[file]; breakHelper = true;
  ({ snapshot } = require(file));
  await assert.rejects(snapshot());
  await read();
  assert.equal(spawned.at(-1), 'powershell.exe');
 }
 console.log(`PASS (${hasHelper ? 'Rust helper' : 'PowerShell'}): 10 fresh native Windows process snapshots averaged ${average.toFixed(1)}ms`);
})().catch(error => { console.error(error); process.exitCode = 1; });
