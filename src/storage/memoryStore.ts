import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import type { MemoryFact } from '../shared/protocol';

const MEMORY_KEY = 'orbit.memory.v1';
const MAX_FACTS = 80;

/**
 * Durable, user-visible memory.
 *
 * Two backends:
 * - `storageRoot` (preferred): Claude-style markdown memory. `MEMORY.md` index
 *   + one topic file per memory under `memory/`, with a `memory.json` source
 *   used for synchronous reads. Machine-local, persisted on disk.
 * - `vscode.Memento` fallback (tests/back-compat): global-state JSON.
 *
 * Patterns researched from Claude Code auto memory (`MEMORY.md` + topic files,
 * `user/feedback/project/reference` kinds) and Antigravity Knowledge Items
 * (persistent memory distilled into artifacts; summaries injected at session
 * start; semantic search/read of details; consolidation/dedup). We implement a
 * deterministic, no-extra-model-required subset. Secrets are never stored.
 */
export class MemoryStore {
  private readonly storageRoot?: string;
  private readonly memoryFile?: string;
  private readonly memoryIndexFile?: string;
  private readonly topicsDir?: string;

  constructor(
    private readonly state: vscode.Memento,
    storageRoot?: string,
  ) {
    this.storageRoot = storageRoot;
    if (storageRoot) {
      this.memoryFile = path.join(storageRoot, 'memory.json');
      this.memoryIndexFile = path.join(storageRoot, 'MEMORY.md');
      this.topicsDir = path.join(storageRoot, 'memory');
    }
  }

  list(workspaceRoot?: string): MemoryFact[] {
    const raw = this.readFacts();
    const scope = normalizeRoot(workspaceRoot);
    return raw
      .filter(isMemoryFact)
      .filter((fact) => {
        if (!fact.workspaceRoot) return true; // global facts visible everywhere
        if (!scope) return true; // no active workspace: don't hide anything
        return normalizeRoot(fact.workspaceRoot) === scope;
      })
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  async add(text: string, workspaceRoot?: string): Promise<MemoryFact> {
    const cleaned = text.replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!cleaned) throw new Error('Memory text is required.');
    if (/\b(api[_-]?key|token|password|secret|authorization)\b/i.test(cleaned)) {
      throw new Error('Refusing to store credential-like text in memory.');
    }
    const fact: MemoryFact = {
      id: `mem-${crypto.randomBytes(6).toString('hex')}`,
      text: cleaned,
      createdAt: Date.now(),
      workspaceRoot: workspaceRoot ? normalizeRoot(workspaceRoot) : undefined,
    };
    // Read unscoped so a new fact is never dropped due to a scope mismatch.
    const facts = [...this.readFacts(), fact].slice(-MAX_FACTS);
    await this.write(facts);
    // Read-back verification: confirm durable persistence actually happened.
    const persisted = this.list(workspaceRoot ?? undefined);
    if (!persisted.some((item) => item.id === fact.id && item.text === fact.text)) {
      throw new Error('Memory was written but could not be read back; not stored.');
    }
    return fact;
  }

  async delete(id: string): Promise<void> {
    const raw = this.readFacts();
    await this.write(raw.filter((fact) => fact.id !== id));
  }

  async clear(): Promise<void> {
    await this.write([]);
  }

  private async write(facts: MemoryFact[]): Promise<void> {
    const next = facts.slice(-MAX_FACTS);
    if (this.storageRoot && this.memoryFile && this.memoryIndexFile && this.topicsDir) {
      try {
        fs.mkdirSync(this.storageRoot, { recursive: true });
        fs.mkdirSync(this.topicsDir, { recursive: true });
        atomicWrite(this.memoryFile, `${JSON.stringify(next, null, 2)}\n`);
        // Rewrite topic files + index so generated markdown stays in sync.
        fs.rmSync(this.topicsDir, { recursive: true, force: true });
        fs.mkdirSync(this.topicsDir, { recursive: true });
        for (const fact of next) {
          const rel = `memory/${fact.id}.md`;
          atomicWrite(path.join(this.storageRoot, rel), topicMarkdown(fact));
        }
        atomicWrite(this.memoryIndexFile, indexMarkdown(next));
        return;
      } catch (error) {
        throw new Error(`Could not persist memory: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    await this.state.update(MEMORY_KEY, next);
  }

  private readFacts(): MemoryFact[] {
    if (this.memoryFile) {
      try {
        if (fs.existsSync(this.memoryFile)) {
          const raw = JSON.parse(fs.readFileSync(this.memoryFile, 'utf8')) as unknown;
          if (Array.isArray(raw)) return raw.filter(isMemoryFact);
        }
      } catch {
        // Fall back to memento below; do not silently return empty.
      }
      return this.readMemento();
    }
    return this.readMemento();
  }

  private readMemento(): MemoryFact[] {
    try {
      const raw = this.state.get<MemoryFact[]>(MEMORY_KEY);
      return Array.isArray(raw) ? raw.filter(isMemoryFact) : [];
    } catch {
      return [];
    }
  }
}

function isMemoryFact(value: unknown): value is MemoryFact {
  if (!value || typeof value !== 'object') return false;
  const fact = value as Partial<MemoryFact>;
  return typeof fact.id === 'string' && typeof fact.text === 'string' && typeof fact.createdAt === 'number';
}

function normalizeRoot(root?: string): string | undefined {
  if (!root) return undefined;
  // Windows paths are case-insensitive; ignore trailing separators.
  return root.replace(/[/\\]+$/, '').toLowerCase();
}

function atomicWrite(file: string, contents: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, contents);
  fs.renameSync(tmp, file);
}

function titleFor(fact: MemoryFact): string {
  const oneLine = fact.text.replace(/\s+/g, ' ').trim();
  return oneLine.length > 68 ? `${oneLine.slice(0, 68).trimEnd()}…` : oneLine || fact.id;
}

function topicMarkdown(fact: MemoryFact): string {
  const created = new Date(fact.createdAt).toISOString();
  return `---
id: ${fact.id}
type: project
created: ${created}
modified: ${created}
${fact.workspaceRoot ? `workspaceRoot: ${fact.workspaceRoot}\n` : ''}---
# ${titleFor(fact)}

${fact.text}
`;
}

function indexMarkdown(facts: MemoryFact[]): string {
  if (facts.length === 0) return '# Orbit memory\n\nNo memories yet.\n';
  const lines = facts.map((fact) => {
    const title = titleFor(fact);
    return `- [${title}](memory/${fact.id}.md) — ${fact.text}`;
  });
  return `# Orbit memory\n\n${lines.join('\n')}\n`;
}
