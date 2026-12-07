const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');

function verifyPackage(archive) {
  asar.uncache(archive);
  const visit = (directory, prefix = '') => {
    for (const [name, entry] of Object.entries(directory.files || {})) {
      const file = path.join(prefix, name);
      if (entry.files) visit(entry, file);
      else if (!entry.link && entry.integrity) {
        const bytes = asar.extractFile(archive, file);
        const hash = crypto.createHash('sha256').update(bytes).digest('hex');
        if (hash !== entry.integrity.hash) throw new Error(`Corrupt packaged file: ${file}. Rebuild before distributing the executable.`);
      }
    }
  };
  visit(asar.getRawHeader(archive).header);
  const manifest = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  if (!manifest.main || !asar.extractFile(archive, path.normalize(manifest.main)).length) throw new Error('Packaged startup script is missing');
  console.log('[build] packaged archive integrity verified');
}

module.exports = context => {
  verifyPackage(path.join(context.appOutDir, 'resources', 'app.asar'));
  // Agents run the subagent MCP server with the app's own executable: it must be a real file, outside the archive.
  // It requires the generated OpenUI prompt next to it.
  for (const name of ['delegate-mcp.js', 'openui-prompt.js']) {
    if (!require('node:fs').existsSync(path.join(context.appOutDir, 'resources', 'app.asar.unpacked', 'electron', name))) {
      throw new Error(`electron/${name} is not unpacked (package.json build.asarUnpack)`);
    }
  }
};
module.exports.verifyPackage = verifyPackage;
if (require.main === module) verifyPackage(process.argv[2]);
