import * as fs from 'node:fs';
import * as path from 'node:path';
import type { FeedbackEvent, MemoryAuditEntry, MemoryConflict, MemoryScope, ProjectKnowledge, SelfLearningMemory, TaskOutcome } from './types';
import type { MemoryStorage } from './MemoryStorage';
import { canonicalJson, sha256, stableId } from './sanitize';

const SCHEMA_VERSION = 1;
const MAX_MEMORIES = 1_000;
const MAX_AUDIT = 2_000;

/** Replaceable persistent local store. No secrets. Atomic + read-back + immutable audit. */
export class SelfLearningMemoryStore implements MemoryStorage {
  private readonly file?: string;
  private readonly auditFile?: string;
  private readonly learningEventsFile?: string;
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(storageRoot?: string) {
    if (storageRoot) {
      this.file = path.join(storageRoot, 'memory.json');
      this.auditFile = path.join(storageRoot, 'audit.jsonl');
      this.learningEventsFile = path.join(storageRoot, 'learning-events.jsonl');
    }
  }

  list(): SelfLearningMemory[] { return this.read().memories.filter(isMemory).slice(0, MAX_MEMORIES); }
  get(id: string): SelfLearningMemory | undefined { return this.list().find((item) => item.id === id); }
  audit(): MemoryAuditEntry[] { return this.readAudit().slice(0, MAX_AUDIT); }

  async save(memory: SelfLearningMemory): Promise<SelfLearningMemory> {
    return this.enqueue(async () => {
      const all = this.list();
      const index = all.findIndex((item) => item.id === memory.id);
      const next = index >= 0 ? all.map((item, i) => (i === index ? memory : item)) : [...all, memory].slice(0, MAX_MEMORIES);
      this.write(next);
      const persisted = this.get(memory.id);
      if (!persisted || persisted.currentHash !== memory.currentHash || persisted.content !== memory.content) {
        throw new Error('Memory was written but could not be read back; not stored.');
      }
      return persisted;
    });
  }

  async update(id: string, patch: Partial<SelfLearningMemory>, actor: MemoryAuditEntry['actor'] = 'system'): Promise<SelfLearningMemory | undefined> {
    return this.enqueue(async () => {
      const all = this.list(); const index = all.findIndex((item) => item.id === id);
      if (index < 0) return undefined;
      const merged = { ...all[index], ...patch };
      const next = all.map((item, i) => (i === index ? merged : item));
      this.write(next);
      const persisted = this.get(id);
      await this.appendAudit({ action: 'memory-update', memoryId: id, actor, detail: `Updated fields: ${Object.keys(patch).join(',')}`, timestamp: Date.now() });
      return persisted;
    });
  }

  async delete(id: string, actor: MemoryAuditEntry['actor'] = 'developer'): Promise<boolean> {
    return this.enqueue(async () => {
      const all = this.list(); const next = all.filter((item) => item.id !== id);
      if (next.length === all.length) return false;
      this.write(next);
      await this.appendAudit({ action: 'memory-delete', memoryId: id, actor, detail: 'Deleted memory.', timestamp: Date.now() });
      return true;
    });
  }

  async clear(filter?: (memory: SelfLearningMemory) => boolean, actor: MemoryAuditEntry['actor'] = 'developer'): Promise<number> {
    return this.enqueue(async () => {
      const all = this.list(); const removed = filter ? all.filter(filter) : all; const keep = filter ? all.filter((item) => !filter(item)) : [];
      if (removed.length > 0) this.backupFile();
      this.write(keep);
      await this.appendAudit({ action: 'memory-clear', actor, detail: `Cleared ${removed.length} memories.`, timestamp: Date.now() });
      return removed.length;
    });
  }

  async appendAudit(entry: Omit<MemoryAuditEntry, 'id' | 'hash' | 'previousHash'>): Promise<MemoryAuditEntry> {
    const existing = this.readAudit();
    const previousHash = existing.at(-1)?.hash;
    const id = stableId('audit', `${entry.action}:${entry.memoryId ?? ''}:${entry.timestamp}:${entry.detail}`);
    const base = { ...entry, id, previousHash };
    const record: MemoryAuditEntry = { ...base, hash: sha256(canonicalJson(base)) };
    if (this.auditFile) {
      try { fs.mkdirSync(path.dirname(this.auditFile), { recursive: true }); fs.appendFileSync(this.auditFile, `${JSON.stringify(record)}\n`); } catch { /* audit must not block memory */ }
    }
    return record;
  }

  search(query: string, scope?: MemoryScope, limit = 100): SelfLearningMemory[] {
    const tokens = query.toLowerCase().split(/\W+/).filter((token) => token.length > 2);
    return this.list().filter((memory) => memory.securityStatus === 'active' || memory.securityStatus === 'safe')
      .filter((memory) => !scope || memory.scope.type === 'global' || (memory.scope.repositoryId ?? memory.scope.workspaceId ?? memory.scope.projectRoot ?? '') === (scope.repositoryId ?? scope.workspaceId ?? scope.projectRoot ?? ''))
      .filter((memory) => tokens.length === 0 || tokens.some((token) => `${memory.content} ${memory.statement} ${memory.tags.join(' ')}`.toLowerCase().includes(token)))
      .slice(0, Math.max(1, limit));
  }

  async replaceAll(memories: SelfLearningMemory[]): Promise<void> { return this.enqueue(async () => { this.backupFile(); this.write(memories.slice(0, MAX_MEMORIES)); }); }
  async appendLearningEvent(event: FeedbackEvent): Promise<void> { if (this.learningEventsFile) { fs.mkdirSync(path.dirname(this.learningEventsFile), { recursive: true }); fs.appendFileSync(this.learningEventsFile, `${JSON.stringify(event)}\n`); } }
  async saveTaskOutcome(_outcome: TaskOutcome): Promise<void> { /* JSON fallback; task outcomes are represented as episodic memories. */ }
  async saveConflict(_conflict: MemoryConflict): Promise<void> { /* JSON fallback; conflicts are derived. */ }
  async saveProjectKnowledge(_knowledge: ProjectKnowledge): Promise<void> { /* JSON fallback; project knowledge is represented as project memories. */ }
  close(): void { /* no handle */ }

  private read(): { version: number; memories: SelfLearningMemory[] } {
    if (!this.file) return { version: SCHEMA_VERSION, memories: [] };
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; memories?: SelfLearningMemory[] };
      return { version: parsed.version ?? SCHEMA_VERSION, memories: Array.isArray(parsed.memories) ? parsed.memories : [] };
    } catch { return { version: SCHEMA_VERSION, memories: [] }; }
  }
  private backupFile(): void {
    if (!this.file) return;
    try { if (fs.existsSync(this.file)) fs.copyFileSync(this.file, `${this.file}.bak`); } catch { /* backup must not block */ }
  }
  private readAudit(): MemoryAuditEntry[] {
    if (!this.auditFile) return [];
    try {
      return fs.readFileSync(this.auditFile, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as MemoryAuditEntry).slice(-MAX_AUDIT).reverse();
    } catch { return []; }
  }
  private write(memories: SelfLearningMemory[]): void {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ version: SCHEMA_VERSION, memories: memories.slice(0, MAX_MEMORIES) }, null, 2)}\n`);
    fs.renameSync(tmp, this.file);
  }
  private enqueue<T>(task: () => Promise<T>): Promise<T> { const run = this.mutationQueue.then(task, task); this.mutationQueue = run.then(() => undefined, () => undefined); return run; }
}

function isMemory(value: unknown): value is SelfLearningMemory { const item = value as SelfLearningMemory; return Boolean(item && typeof item.id === 'string' && typeof item.content === 'string'); }
