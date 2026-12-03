#!/usr/bin/env node
/**
 * Compiles the Windows AppContainer launcher with the .NET Framework C#
 * compiler that ships with Windows. The resulting executable is bundled in
 * the VSIX; end users never need a compiler. On non-Windows hosts this is a
 * no-op so `npm run build` stays cross-platform.
 */
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

if (process.platform !== 'win32') {
  console.log('[orbit] skipping Windows sandbox helper on this platform');
  process.exit(0);
}

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'resources', 'sandbox', 'OrbitSandbox.cs');
const output = path.join(root, 'resources', 'sandbox', 'orbit-sandbox.exe');
const candidates = [
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];

if (!fs.existsSync(source)) {
  console.error(`[orbit] sandbox source missing: ${source}`);
  process.exit(1);
}

const csc = candidates.find((candidate) => fs.existsSync(candidate));
if (!csc) {
  // A prebuilt helper is committed, so this is only fatal when it is also absent.
  if (fs.existsSync(output)) {
    console.log('[orbit] csc.exe not found; using the checked-in sandbox helper');
    process.exit(0);
  }
  console.error('[orbit] cannot build the Windows sandbox helper: csc.exe not found and no prebuilt binary exists');
  process.exit(1);
}

fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync(csc, ['/nologo', '/target:exe', '/platform:anycpu', `/out:${output}`, source], {
  stdio: 'inherit',
});
console.log(`[orbit] built ${path.relative(root, output)}`);
