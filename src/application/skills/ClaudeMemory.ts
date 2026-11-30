import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface ClaudeMemorySource { path: string; kind: 'project' | 'user' | 'local' | 'managed' | 'rules'; content: string }

/**
 * Claude-Code-style memory/instruction files. `memoryFacts` remains Orbit's
 * durable auto-memory; this adds CLAUDE.md/AGENTS.md as system-prompt context.
 */
export async function loadClaudeMemory(workspaceRoot?: string, userRoot = homeRoot()): Promise<string[]> {
  const sources: ClaudeMemorySource[] = [];
  const read = async (file: string, kind: ClaudeMemorySource['kind']) => {
    try { const content = await fs.readFile(file, 'utf8'); if (content.trim()) sources.push({ path: file, kind, content: stripBlockComments(content) }); } catch { /* optional */ }
  };
  if (workspaceRoot) {
    const root = path.resolve(workspaceRoot);
    await read(path.join(root, 'CLAUDE.md'), 'project');
    await read(path.join(root, 'CLAUDE.local.md'), 'local');
    await read(path.join(root, '.claude', 'CLAUDE.md'), 'project');
    await read(path.join(root, 'AGENTS.md'), 'project');
    await readRules(path.join(root, '.claude', 'rules'), sources);
  }
  await read(path.join(userRoot, '.claude', 'CLAUDE.md'), 'user');
  await readRules(path.join(userRoot, '.claude', 'rules'), sources);
  return sources.map((s) => `${s.kind}: ${s.path}\n${s.content}`);
}

async function readRules(root: string, sources: ClaudeMemorySource[]): Promise<void> {
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isDirectory()) await readRules(path.join(root, entry.name), sources);
    else if (entry.name.endsWith('.md')) {
      try { const content = await fs.readFile(path.join(root, entry.name), 'utf8'); if (content.trim()) sources.push({ path: path.join(root, entry.name), kind: 'rules', content: stripBlockComments(content) }); } catch { /* optional */ }
    }
  }
}

function stripBlockComments(text: string): string { return text.replace(/<!--[\s\S]*?-->/g, ''); }
function homeRoot(): string { return process.env.HOME ?? process.env.USERPROFILE ?? process.cwd(); }
