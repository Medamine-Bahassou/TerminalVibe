const fs = require('node:fs/promises');
const path = require('node:path');
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
async function readAttachmentPreview(file) {
  if (typeof file !== 'string' || file.length > 4096 || !path.isAbsolute(file)) return { error: 'Invalid path' };
  let handle;
  try {
    handle = await fs.open(file, 'r');
    const stat = await handle.stat();
    if (!stat.isFile()) return { error: 'Not a file' };
    if (stat.size > MAX_PREVIEW_BYTES) return { error: 'File is too large to preview (2 MB limit)' };
    const buffer = Buffer.alloc(MAX_PREVIEW_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > MAX_PREVIEW_BYTES) return { error: 'File is too large to preview (2 MB limit)' };
    const data = buffer.subarray(0, bytesRead);
    if (data.includes(0)) return { error: 'Binary files cannot be previewed' };
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(data) };
  } catch { return { error: 'Cannot preview this file as text' }; }
  finally { await handle?.close(); }
}
// .xlsx / .xlsm: the XML parts a preview needs, unzipped with zlib (an Office file is a zip of XML).
const XLSX_PARTS = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/;
const OFFICE_PARTS = { xlsx: XLSX_PARTS, xlsm: XLSX_PARTS };
const MAX_OFFICE_BYTES = 20 * 1024 * 1024;
async function readOfficePreview(file) {
  if (typeof file !== 'string' || file.length > 4096 || !path.isAbsolute(file)) return { error: 'Invalid path' };
  const kind = path.extname(file).slice(1).toLowerCase();
  if (!OFFICE_PARTS[kind]) return { error: 'Not an Office file' };
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return { error: 'Not a file' };
    if (stat.size > MAX_OFFICE_BYTES) return { error: 'File is too large to preview (20 MB limit)', external: true };
    return { kind, parts: unzipParts(await fs.readFile(file), OFFICE_PARTS[kind]) };
  } catch { return { error: `Couldn’t preview this .${kind} file`, external: true }; }
}
// Opening a file in its default app is allowed only for documents (never scripts or executables).
const OPENABLE_EXT = /^(pdf|docx?|docm|odt|rtf|pages|xlsx?|xlsm|xlsb|ods|numbers|csv|tsv|pptx?|pptm|odp|key)$/;
const canOpenDocument = file => typeof file === 'string' && path.isAbsolute(file) && OPENABLE_EXT.test(path.extname(file).slice(1).toLowerCase());
// Entries whose name matches `want`, as UTF-8 text. Stored (0) and deflated (8) entries only, as Office writes them.
function unzipParts(buf, want) {
  const zlib = require('node:zlib');
  let eocd = buf.length - 22;
  while (eocd >= Math.max(0, buf.length - 65557) && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  if (eocd < 0 || buf.readUInt32LE(eocd) !== 0x06054b50) throw new Error('not a zip');
  const parts = {};
  let at = buf.readUInt32LE(eocd + 16);
  for (let n = buf.readUInt16LE(eocd + 10); n > 0; n--) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('bad zip');
    const method = buf.readUInt16LE(at + 10), size = buf.readUInt32LE(at + 20), nameLen = buf.readUInt16LE(at + 28);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen), local = buf.readUInt32LE(at + 42);
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (!want.test(name) || (method !== 0 && method !== 8)) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), data = buf.subarray(start, start + size);
    parts[name] = (method ? zlib.inflateRawSync(data, { maxOutputLength: MAX_OFFICE_BYTES }) : data).toString('utf8'); // capped: no zip bombs
  }
  return parts;
}
module.exports = { readAttachmentPreview, readOfficePreview, unzipParts, canOpenDocument };
