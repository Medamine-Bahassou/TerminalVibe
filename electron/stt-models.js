// Dictation models (Vosk). The composer's Vosk worker (vendor/vosk.js) fetches a model archive by URL, but
// alphacephei.com sends no CORS headers, so the main process downloads it once into ~/.terminalvibe/models
// and serves it to the renderer as tvmodel://vosk/<name>.zip.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const SCHEME = 'tvmodel';
const NAME = /^vosk-model-[a-z0-9][\w.-]*$/i;
const SOURCES = name => [
  `https://huggingface.co/localstack/vosk-models/resolve/main/${name}.zip`,
  `https://huggingface.co/super-boy/vosk-models/resolve/main/${name}.zip`, // same zips (ar-tn, uk, …); alphacephei is ~60 KB/s
  `https://alphacephei.com/vosk/models/${name}.zip`,
];
const pending = new Map(); // name -> download promise

// Must run before app 'ready'.
function registerSttScheme(protocol) {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
}

function setupSttModels({ protocol, ipcMain, net, dir }) {
  const fileOf = name => path.join(dir, name + '.zip');

  protocol.handle(SCHEME, req => {
    const name = decodeURIComponent(new URL(req.url).pathname.slice(1)).replace(/\.zip$/, '');
    const file = NAME.test(name) && fileOf(name);
    if (!file || !fs.existsSync(file)) return new Response('Not found', { status: 404, headers: { 'access-control-allow-origin': '*' } });
    return new Response(Readable.toWeb(fs.createReadStream(file)), {
      headers: { 'content-type': 'application/zip', 'content-length': String(fs.statSync(file).size), 'access-control-allow-origin': '*' },
    });
  });

  // A usable zip: PK header plus an end-of-central-directory record near the tail. A download cut
  // short mid-stream can still end "cleanly" (no content-length to check), so the length alone isn't proof.
  function isValidZip(file) {
    try {
      const { size } = fs.statSync(file);
      if (size < 22) return false;
      const head = Buffer.alloc(4), tail = Buffer.alloc(Math.min(size, 65557));
      const fd = fs.openSync(file, 'r');
      fs.readSync(fd, head, 0, 4, 0);
      fs.readSync(fd, tail, 0, tail.length, size - tail.length);
      fs.closeSync(fd);
      return head.toString('latin1') === 'PK\x03\x04' && tail.includes(Buffer.from('PK\x05\x06', 'latin1'));
    } catch { return false; }
  }

  // One source, downloaded to `part` and zip-checked. Servers throttle per connection (alphacephei
  // ~60 KB/s each), so when ranges work the file is fetched in parallel chunks; otherwise one stream.
  async function downloadFrom(name, sender, url, part) {
    const probe = await net.fetch(url, { credentials: 'omit', headers: { Range: 'bytes=0-0' } });
    if (!probe.ok) throw new Error(`Download failed (HTTP ${probe.status})`);
    const rangeTotal = +(/\/(\d+)$/.exec(probe.headers.get('content-range') || '')?.[1] || 0);
    let received = 0, last = 0;
    const report = total => {
      if (Date.now() - last > 200 && !sender.isDestroyed()) { last = Date.now(); sender.send('stt:progress', { name, received, total }); }
    };
    if (probe.status === 206 && rangeTotal > 16 * 1024 * 1024) {
      const CHUNK = 8 * 1024 * 1024, spans = [];
      for (let s = 0; s < rangeTotal; s += CHUNK) spans.push([s, Math.min(rangeTotal, s + CHUNK) - 1]);
      const fd = fs.openSync(part, 'w');
      try {
        let next = 0;
        const worker = async () => {
          while (next < spans.length) {
            const [start, end] = spans[next++];
            const res = await net.fetch(url, { credentials: 'omit', headers: { Range: `bytes=${start}-${end}` } });
            if (res.status !== 206) throw new Error(`Download failed (HTTP ${res.status})`);
            let got = 0;
            await pipeline(Readable.fromWeb(res.body), new (require('stream').Transform)({
              transform(chunk, _enc, done) {
                fs.writeSync(fd, chunk, 0, chunk.length, start + got);
                got += chunk.length; received += chunk.length; report(rangeTotal);
                done();
              },
            }));
            if (got !== end - start + 1) throw new Error('Download was cut short');
          }
        };
        await Promise.all(Array.from({ length: Math.min(6, spans.length) }, worker));
      } finally { fs.closeSync(fd); }
      if (received !== rangeTotal) throw new Error('Download was cut short');
    } else { // ranges refused: stream the probe response (a refused range returns the whole file)
      let body = probe.body, total = rangeTotal || +probe.headers.get('content-length') || 0;
      if (probe.status === 206) { // ranges work but the file is small: fetch it whole instead
        const res = await net.fetch(url, { credentials: 'omit' });
        if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
        body = res.body; total = +res.headers.get('content-length') || 0;
      }
      await pipeline(Readable.fromWeb(body), new (require('stream').Transform)({
        transform(chunk, _enc, done) { received += chunk.length; report(total); done(null, chunk); },
      }), fs.createWriteStream(part));
      if (total && received !== total) throw new Error('Download was cut short');
    }
    if (!isValidZip(part)) throw new Error('Download was cut short');
  }

  async function download(name, sender) {
    fs.mkdirSync(dir, { recursive: true });
    const part = fileOf(name) + '.part';
    let lastErr;
    for (const url of SOURCES(name)) {
      try {
        await downloadFrom(name, sender, url, part);
        fs.renameSync(part, fileOf(name));
        return;
      } catch (err) { lastErr = err; fs.rmSync(part, { force: true }); }
    }
    throw lastErr || new Error('Download failed');
  }

  // Resolves to { url } once the model is on disk (downloading it the first time), or { error }.
  ipcMain.handle('stt:model', async (e, name) => {
    if (!NAME.test(name || '')) return { error: 'Unknown speech model' };
    try {
      if (fs.existsSync(fileOf(name)) && !isValidZip(fileOf(name))) fs.rmSync(fileOf(name), { force: true }); // cut-short download left on disk: fetch it again
      if (!fs.existsSync(fileOf(name))) {
        if (!pending.has(name)) pending.set(name, download(name, e.sender).finally(() => pending.delete(name)));
        await pending.get(name);
      }
      return { url: `${SCHEME}://vosk/${name}.zip` };
    } catch (err) { return { error: err.message }; }
  });

  // Names of models already on disk (and valid), so the picker can show what still needs downloading.
  ipcMain.handle('stt:list', () => {
    try {
      return fs.readdirSync(dir)
        .filter(f => f.endsWith('.zip') && NAME.test(f.slice(0, -4)) && isValidZip(path.join(dir, f)))
        .map(f => f.slice(0, -4));
    } catch { return []; }
  });
}

module.exports = { registerSttScheme, setupSttModels };
