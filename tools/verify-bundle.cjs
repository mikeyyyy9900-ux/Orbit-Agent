const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const bundlePath = path.resolve(__dirname, '..', 'dist', 'extension.js');
if (!fs.existsSync(bundlePath)) {
  console.error('[orbit] dist/extension.js is missing; run npm run build first.');
  process.exit(1);
}

// VS Code is provided by the extension host, not by the bundle.
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return {};
  return originalLoad.apply(this, arguments);
};

try {
  require(bundlePath);
  console.log('[orbit] extension bundle loads cleanly.');
} catch (error) {
  console.error('[orbit] extension bundle failed to load. This would leave the UI blank in VS Code.');
  console.error(error);
  process.exit(1);
}
