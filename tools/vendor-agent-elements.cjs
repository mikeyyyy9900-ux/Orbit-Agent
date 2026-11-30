/**
 * Vendor the agent-elements registry components into the webview verbatim.
 *
 *   node tools/vendor-agent-elements.cjs [--cache <dir>]
 *
 * Files are written exactly as upstream publishes them, at the target path the
 * registry declares, so their relative imports resolve without a single edit.
 * The lock file records a hash per file; webview/src/components/agent-elements/
 * vendored.test.ts fails the build if anyone hand-edits them.
 *
 * --cache reads payloads from a directory of <item>.json instead of the network.
 */
const fs = require('node:fs');
const path = require('node:path');

const REGISTRY = 'https://agent-elements.21st.dev/r';
const ROOT = path.resolve(__dirname, '..');
const SOURCE_ROOT = path.join(ROOT, 'webview', 'src');
const LOCK_PATH = path.join(SOURCE_ROOT, 'components', 'agent-elements', 'agent-elements.lock.json');

/**
 * spiral-loader is deliberately excluded: it imports next/dynamic and
 * next-themes, neither of which can run in a bundled Vite webview, and nothing
 * else in the set references it. tool-group is excluded because no vendored
 * file imports it, so it would be 21 KB of dead weight.
 */
const ITEMS = [
  'text-shimmer',
  'thinking-tool',
  'generic-tool',
  'edit-tool',
  'bash-tool',
  'search-tool',
  'plan-tool',
  'todo-tool',
  'question-tool',
  'markdown',
  'error-message',
];

async function loadItem(item, cacheDir) {
  if (cacheDir) {
    return JSON.parse(fs.readFileSync(path.join(cacheDir, `${item}.json`), 'utf8'));
  }
  const response = await fetch(`${REGISTRY}/${item}.json`);
  if (!response.ok) throw new Error(`${item}: HTTP ${response.status}`);
  return response.json();
}

async function main() {
  const cacheIndex = process.argv.indexOf('--cache');
  const cacheDir = cacheIndex >= 0 ? process.argv[cacheIndex + 1] : null;

  const files = new Map();
  const dependencies = new Set();
  const conflicts = [];

  for (const item of ITEMS) {
    const payload = await loadItem(item, cacheDir);
    for (const dependency of payload.dependencies ?? []) dependencies.add(dependency);
    for (const entry of payload.files ?? []) {
      const target = entry.target ?? entry.path;
      if (!target.startsWith('components/agent-elements/')) {
        throw new Error(`${item}: unexpected target ${target}`);
      }
      const existing = files.get(target);
      if (existing && existing.content !== entry.content) {
        conflicts.push(`${target} (${existing.item} vs ${item})`);
        continue;
      }
      if (!existing) files.set(target, { content: entry.content, type: entry.type, item });
    }
  }

  if (conflicts.length > 0) {
    throw new Error(`upstream ships divergent copies of the same file:\n  ${conflicts.join('\n  ')}`);
  }

  const manifest = [];
  for (const [target, entry] of [...files.entries()].sort()) {
    const buffer = Buffer.from(entry.content, 'utf8');
    const absolute = path.join(SOURCE_ROOT, target);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, buffer);
    manifest.push({
      target,
      type: entry.type,
      sha256: require('node:crypto').createHash('sha256').update(buffer).digest('hex'),
      bytes: buffer.length,
    });
  }

  fs.writeFileSync(
    LOCK_PATH,
    `${JSON.stringify(
      {
        registry: REGISTRY,
        items: ITEMS,
        dependencies: [...dependencies].sort(),
        files: manifest,
      },
      null,
      2,
    )}\n`,
  );

  const total = manifest.reduce((sum, file) => sum + file.bytes, 0);
  console.log(`vendored ${manifest.length} files (${(total / 1024).toFixed(1)} KB) from ${ITEMS.length} items`);
  console.log(`dependencies: ${[...dependencies].sort().join(', ')}`);
  console.log(`lock: ${path.relative(ROOT, LOCK_PATH)}`);
}

main().catch((error) => {
  console.error(String(error.message ?? error));
  process.exitCode = 1;
});
