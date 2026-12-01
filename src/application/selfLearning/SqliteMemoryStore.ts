import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { canonicalJson, sanitizeMemoryText, sha256, stableId } from './sanitize';
import { safeParseMemory } from './schemas';
import { MemoryIntegrityService } from './MemoryIntegrityService';
import type { MemoryStorage } from './MemoryStorage';
import type { FeedbackEvent, MemoryAuditEntry, MemoryConflict, MemoryScope, ProjectKnowledge, SelfLearningMemory, TaskOutcome } from './types';
import type { SelfLearningMemory as MemoryRecord } from './types';

const CURRENT_SCHEMA_VERSION = 1;
const MAX_MEMORIES = 10_000;
const localRequire = createRequire(__filename);

type DatabaseSyncConstructor = new (path: string, options?: { open?: boolean }) => DatabaseSync;

/** Runtime probe: node:sqlite is available in VS Code 1.148/Node 24. Older hosts use JSON fallback. */
export function isSqliteAvailable(): boolean {
  try { return typeof loadDatabaseSync() === 'function'; } catch { return false; }
}
function loadDatabaseSync(): DatabaseSyncConstructor {
  const module = localRequire('node:sqlite') as { DatabaseSync?: DatabaseSyncConstructor };
  if (!module.DatabaseSync) throw new Error('node:sqlite is unavailable; use SelfLearningMemoryStore fallback.');
  return module.DatabaseSync;
}

/**
 * SQLite-backed persistent memory. Node 22.5+/24 `node:sqlite`, no native npm binding.
 * WAL + transactions + migrations + FTS5. Use JSON `SelfLearningMemoryStore` only as fallback.
 */
export class SqliteMemoryStore implements MemoryStorage {
  private readonly db: DatabaseSync;
  private readonly integrity = new MemoryIntegrityService();
  private closed = false;

  constructor(storageRoot: string) {
    fs.mkdirSync(storageRoot, { recursive: true });
    const database = loadDatabaseSync();
    this.db = new database(path.join(storageRoot, 'orbit-learning.sqlite'), { open: true });
    // DELETE journal avoids lingering WAL/SHM handles on Windows test workspaces.
    this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.migrate();
    this.checkIntegrity();
  }

  list(): SelfLearningMemory[] {
    const rows = this.db.prepare('SELECT payload_json FROM memories WHERE security_status != ? ORDER BY updated_at DESC LIMIT ?').all('blocked', MAX_MEMORIES) as Array<{ payload_json: string }>;
    return rows.flatMap((row) => { const parsed = safeParseMemory(JSON.parse(row.payload_json)); return parsed.ok ? [parsed.memory] : []; });
  }

  get(id: string): SelfLearningMemory | undefined { return this.list().find((item) => item.id === id); }

  async save(memory: SelfLearningMemory): Promise<SelfLearningMemory> {
    const validated = safeParseMemory(memory); if (!validated.ok) throw new Error(`Invalid memory record: ${validated.error}`);
    const record = validated.memory; this.persist(record);
    const persisted = this.get(record.id); if (!persisted || persisted.currentHash !== record.currentHash) throw new Error('Memory was written but could not be read back; not stored.');
    return persisted;
  }

  async update(id: string, patch: Partial<SelfLearningMemory>, actor: MemoryAuditEntry['actor'] = 'system'): Promise<SelfLearningMemory | undefined> {
    const current = this.get(id); if (!current) return undefined;
    const merged = { ...current, ...patch, id }; const validated = safeParseMemory(merged); if (!validated.ok) throw new Error(`Invalid memory record: ${validated.error}`);
    this.persist(validated.memory);
    await this.appendAudit({ action: 'memory-update', memoryId: id, actor, detail: `Updated fields: ${Object.keys(patch).join(',')}`, timestamp: Date.now() });
    return this.get(id);
  }

  async delete(id: string, actor: MemoryAuditEntry['actor'] = 'developer'): Promise<boolean> {
    return this.transaction(() => {
      const result = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
      this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(id);
      if (result.changes === 0) return false;
      this.appendAuditSync({ action: 'memory-delete', memoryId: id, actor, detail: 'Deleted memory.', timestamp: Date.now() });
      return true;
    });
  }

  async clear(filter?: (memory: SelfLearningMemory) => boolean, actor: MemoryAuditEntry['actor'] = 'developer'): Promise<number> {
    return this.transaction(() => {
      const all = this.list(); const removed = filter ? all.filter(filter) : all;
      for (const memory of removed) { this.db.prepare('DELETE FROM memories WHERE id = ?').run(memory.id); this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(memory.id); }
      if (removed.length > 0) this.appendAuditSync({ action: 'memory-clear', actor, detail: `Cleared ${removed.length} memories.`, timestamp: Date.now() });
      return removed.length;
    });
  }

  async replaceAll(memories: SelfLearningMemory[]): Promise<void> {
    this.transaction(() => {
      this.db.exec('DELETE FROM memories; DELETE FROM memory_fts; DELETE FROM memory_versions; DELETE FROM memory_sources; DELETE FROM memory_relationships; DELETE FROM quarantined_memories; DELETE FROM memory_verification_records;');
      for (const memory of memories.slice(0, MAX_MEMORIES)) { const validated = safeParseMemory(memory); if (validated.ok) this.persist(validated.memory, false, false); }
    });
  }

  audit(): MemoryAuditEntry[] {
    const rows = this.db.prepare('SELECT * FROM memory_audit_logs ORDER BY timestamp DESC LIMIT 2000').all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({ id: String(row.id), timestamp: Number(row.timestamp), action: String(row.action), memoryId: row.memory_id ? String(row.memory_id) : undefined, actor: row.actor === 'developer' ? 'developer' : row.actor === 'agent' ? 'agent' : 'system', detail: String(row.detail ?? ''), hash: String(row.hash ?? ''), previousHash: row.previous_hash ? String(row.previous_hash) : undefined }));
  }

  async appendAudit(entry: Omit<MemoryAuditEntry, 'id' | 'hash' | 'previousHash'>): Promise<MemoryAuditEntry> { return this.transaction(() => this.appendAuditSync(entry)); }

  search(query: string, scope?: MemoryScope, limit = 100): SelfLearningMemory[] {
    const safeQuery = ftsQuery(query); let ids: string[] = [];
    if (safeQuery) {
      try { ids = (this.db.prepare('SELECT id FROM memory_fts WHERE memory_fts MATCH ? ORDER BY rank LIMIT ?').all(safeQuery, Math.max(1, limit * 4)) as Array<{ id: string }>).map((row) => row.id); } catch { ids = []; }
    }
    const allowed = new Set(ids);
    const filtered = this.list().filter((memory) => memory.securityStatus === 'active' || memory.securityStatus === 'safe')
      .filter((memory) => !safeQuery || allowed.has(memory.id) || keywordMatch(query, memory))
      .filter((memory) => !scope || projectVisible(memory.scope, scope));
    return filtered.slice(0, Math.max(1, limit));
  }

  async appendLearningEvent(event: FeedbackEvent): Promise<void> {
    this.db.prepare('INSERT INTO learning_events (id, kind, timestamp, task_id, workspace_root, detail, verified, source, payload_json) VALUES (?,?,?,?,?,?,?,?,?)').run(event.id, event.kind, event.timestamp, event.taskId ?? null, event.workspaceRoot ?? null, event.detail, event.verified ? 1 : 0, event.source, canonicalJson(event));
  }

  async saveTaskOutcome(outcome: TaskOutcome): Promise<void> {
    this.db.prepare('INSERT OR REPLACE INTO task_outcomes (task_id, task_request, outcome, verified_success, tests_passed, build_succeeded, user_accepted, regressions, timestamp, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?)').run(outcome.taskId, outcome.taskRequest, outcome.outcome, outcome.verifiedSuccess ? 1 : 0, outcome.testsPassed === undefined ? null : outcome.testsPassed ? 1 : 0, outcome.buildSucceeded === undefined ? null : outcome.buildSucceeded ? 1 : 0, outcome.userAccepted === undefined ? null : outcome.userAccepted ? 1 : 0, outcome.regressions ? 1 : 0, outcome.timestamp, canonicalJson(outcome));
  }

  async saveConflict(conflict: MemoryConflict): Promise<void> {
    const memoryId = conflict.memoryIds[0] ?? '';
    this.db.prepare('INSERT OR REPLACE INTO memory_conflicts (id, memory_id, status, topic, description, can_auto_resolve, requires_clarification, payload_json, detected_at, resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?)').run(conflict.id, memoryId, conflict.status, conflict.topic, conflict.description, conflict.canAutoResolve ? 1 : 0, conflict.requiresClarification ? 1 : 0, canonicalJson(conflict), conflict.detectedAt, conflict.resolvedAt ?? null);
  }

  async saveProjectKnowledge(knowledge: ProjectKnowledge): Promise<void> {
    this.db.prepare('INSERT OR REPLACE INTO project_knowledge (project_fingerprint, project_root, project_name, payload_json, updated_at) VALUES (?,?,?,?,?)').run(knowledge.projectFingerprint, knowledge.projectRoot, knowledge.projectName ?? null, canonicalJson(knowledge), Date.now());
  }

  /** Save a developer preference normalized table in addition to memory. */
  async saveDeveloperPreference(memory: SelfLearningMemory): Promise<void> {
    this.db.prepare('INSERT OR REPLACE INTO developer_preferences (id, scope_type, scope_id, content, explicit, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(memory.id, memory.scope.type, memory.scope.repositoryId ?? memory.scope.workspaceId ?? memory.scope.taskId ?? '', memory.content, memory.verificationStatus === 'explicit' ? 1 : 0, memory.createdAt, memory.updatedAt);
  }

  /** Public transaction wrapper for atomic multi-step memory operations and recovery tests. */
  atomic<T>(task: () => T): T { return this.transaction(task); }

  close(): void {
    if (this.closed) return;
    try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* close must not fail on checkpoint */ }
    try { this.db.close(); } catch { /* already closed */ }
    this.closed = true;
  }

  private persist(memory: SelfLearningMemory, audit = true, transactional = true): void {
    const scopeId = memory.scope.repositoryId ?? memory.scope.workspaceId ?? memory.scope.taskId ?? memory.scope.projectRoot ?? '';
    const write = () => {
      this.db.prepare(`INSERT OR REPLACE INTO memories (id, content, statement, category, kind, scope_type, workspace_id, repository_id, project_root, task_id, source_class, trust, verification_status, security_status, confidence, created_at, updated_at, last_used_at, project_fingerprint, original_hash, current_hash, payload_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        memory.id, memory.content, memory.statement, memory.category, memory.kind, memory.scope.type, memory.scope.workspaceId ?? null, memory.scope.repositoryId ?? null, memory.scope.projectRoot ?? null, memory.scope.taskId ?? null,
        memory.source.sourceClass, memory.trust, memory.verificationStatus, memory.securityStatus, memory.confidence, memory.createdAt, memory.updatedAt, memory.lastUsedAt ?? null, memory.projectFingerprint ?? null, memory.originalHash, memory.currentHash, canonicalJson(memory),
      );
      this.db.prepare('DELETE FROM memory_fts WHERE id = ?').run(memory.id);
      this.db.prepare('INSERT INTO memory_fts (id, content, statement, tags) VALUES (?,?,?,?)').run(memory.id, memory.content, memory.statement, memory.tags.join(' '));
      for (const version of memory.versions) this.db.prepare('INSERT OR REPLACE INTO memory_versions (memory_id, version, previous_value, updated_value, changed_at, source_of_change, reason, resolution_method, hash) VALUES (?,?,?,?,?,?,?,?,?)').run(memory.id, version.version, version.previousValue ?? null, version.updatedValue ?? null, version.changedAt, version.sourceOfChange, version.reason ?? null, version.resolutionMethod ?? null, version.hash ?? null);
      this.db.prepare('INSERT OR REPLACE INTO memory_sources (memory_id, source_class, reference, provenance, observed_at, source_event_id) VALUES (?,?,?,?,?,?)').run(memory.id, memory.source.sourceClass, memory.source.reference ?? null, memory.source.provenance, memory.source.observedAt, memory.source.sourceEventId ?? null);
      this.db.prepare('DELETE FROM memory_relationships WHERE from_id = ?').run(memory.id);
      for (const related of memory.relatedMemoryIds) this.db.prepare('INSERT OR IGNORE INTO memory_relationships (from_id, to_id, relation) VALUES (?,?,?)').run(memory.id, related, 'related');
      for (const source of memory.sourceMemoryIds ?? []) this.db.prepare('INSERT OR IGNORE INTO memory_relationships (from_id, to_id, relation) VALUES (?,?,?)').run(memory.id, source, 'source');
      this.db.prepare('INSERT OR REPLACE INTO memory_verification_records (memory_id, original_hash, current_hash, verified, checked_at) VALUES (?,?,?,?,?)').run(memory.id, memory.originalHash, memory.currentHash, this.integrity.verify(memory) ? 1 : 0, Date.now());
      if (memory.securityStatus === 'quarantined' || memory.trust === 'suspicious') this.db.prepare('INSERT OR REPLACE INTO quarantined_memories (memory_id, reason, created_at) VALUES (?,?,?)').run(memory.id, memory.quarantineReason ?? (memory.suspiciousReasons ?? []).join(';'), memory.updatedAt); else this.db.prepare('DELETE FROM quarantined_memories WHERE memory_id = ?').run(memory.id);
      if (memory.category === 'global-preference' || memory.scope.type === 'global' || memory.kind === 'preference' || memory.kind === 'instruction') {
        this.db.prepare('INSERT OR REPLACE INTO developer_preferences (id, scope_type, scope_id, content, explicit, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(memory.id, memory.scope.type, scopeId, memory.content, memory.verificationStatus === 'explicit' ? 1 : 0, memory.createdAt, memory.updatedAt);
      }
    };
    if (transactional) this.transaction(write); else write();
    if (audit) { /* audit is written by MemoryManager; no duplicate here */ }
  }

  private appendAuditSync(entry: Omit<MemoryAuditEntry, 'id' | 'hash' | 'previousHash'>): MemoryAuditEntry {
    const previous = this.db.prepare('SELECT hash FROM memory_audit_logs ORDER BY timestamp DESC, id DESC LIMIT 1').get() as { hash?: string } | undefined;
    const id = stableId('audit', `${entry.action}:${entry.memoryId ?? ''}:${entry.timestamp}:${entry.detail}`);
    const base = { ...entry, id, previousHash: previous?.hash }; const hash = sha256(canonicalJson(base));
    this.db.prepare('INSERT INTO memory_audit_logs (id, timestamp, action, memory_id, actor, detail, hash, previous_hash) VALUES (?,?,?,?,?,?,?,?)').run(id, entry.timestamp, entry.action, entry.memoryId ?? null, entry.actor, sanitizeMemoryText(entry.detail, 4_000), hash, previous?.hash ?? null);
    return { ...base, hash };
  }

  private transaction<T>(task: () => T): T {
    this.db.exec('BEGIN IMMEDIATE'); try { const result = task(); this.db.exec('COMMIT'); return result; } catch (error) { try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ } throw error; }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY, content TEXT NOT NULL, statement TEXT NOT NULL, category TEXT NOT NULL, kind TEXT NOT NULL,
        scope_type TEXT NOT NULL, workspace_id TEXT, repository_id TEXT, project_root TEXT, task_id TEXT,
        source_class TEXT NOT NULL, trust TEXT NOT NULL, verification_status TEXT NOT NULL, security_status TEXT NOT NULL,
        confidence REAL NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_used_at INTEGER,
        project_fingerprint TEXT, original_hash TEXT NOT NULL, current_hash TEXT NOT NULL, payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_memories_scope ON memories(scope_type, workspace_id, repository_id, project_root, task_id);
      CREATE INDEX IF NOT EXISTS idx_memories_category ON memories(category, kind);
      CREATE INDEX IF NOT EXISTS idx_memories_trust ON memories(trust, verification_status, security_status);
      CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_memories_project ON memories(project_fingerprint);
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(id UNINDEXED, content, statement, tags, tokenize='unicode61');
      CREATE TABLE IF NOT EXISTS memory_versions (memory_id TEXT NOT NULL, version INTEGER NOT NULL, previous_value TEXT, updated_value TEXT, changed_at INTEGER NOT NULL, source_of_change TEXT NOT NULL, reason TEXT, resolution_method TEXT, hash TEXT, PRIMARY KEY(memory_id, version), FOREIGN KEY(memory_id) REFERENCES memories(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS memory_sources (memory_id TEXT PRIMARY KEY, source_class TEXT NOT NULL, reference TEXT, provenance TEXT NOT NULL, observed_at INTEGER NOT NULL, source_event_id TEXT, FOREIGN KEY(memory_id) REFERENCES memories(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS memory_conflicts (id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, status TEXT NOT NULL, topic TEXT, description TEXT, can_auto_resolve INTEGER NOT NULL, requires_clarification INTEGER NOT NULL, payload_json TEXT NOT NULL, detected_at INTEGER NOT NULL, resolved_at INTEGER);
      CREATE INDEX IF NOT EXISTS idx_memory_conflicts_memory ON memory_conflicts(memory_id, status);
      CREATE TABLE IF NOT EXISTS memory_relationships (from_id TEXT NOT NULL, to_id TEXT NOT NULL, relation TEXT NOT NULL, PRIMARY KEY(from_id, to_id, relation));
      CREATE TABLE IF NOT EXISTS learning_events (id TEXT PRIMARY KEY, kind TEXT NOT NULL, timestamp INTEGER NOT NULL, task_id TEXT, workspace_root TEXT, detail TEXT NOT NULL, verified INTEGER NOT NULL, source TEXT NOT NULL, payload_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_learning_events_task ON learning_events(task_id, timestamp DESC);
      CREATE TABLE IF NOT EXISTS task_outcomes (task_id TEXT PRIMARY KEY, task_request TEXT NOT NULL, outcome TEXT NOT NULL, verified_success INTEGER NOT NULL, tests_passed INTEGER, build_succeeded INTEGER, user_accepted INTEGER, regressions INTEGER NOT NULL, timestamp INTEGER NOT NULL, payload_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS developer_preferences (id TEXT PRIMARY KEY, scope_type TEXT NOT NULL, scope_id TEXT NOT NULL, content TEXT NOT NULL, explicit INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS project_knowledge (project_fingerprint TEXT PRIMARY KEY, project_root TEXT NOT NULL, project_name TEXT, payload_json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_audit_logs (id TEXT PRIMARY KEY, timestamp INTEGER NOT NULL, action TEXT NOT NULL, memory_id TEXT, actor TEXT NOT NULL, detail TEXT NOT NULL, hash TEXT NOT NULL, previous_hash TEXT);
      CREATE INDEX IF NOT EXISTS idx_memory_audit_time ON memory_audit_logs(timestamp DESC);
      CREATE TABLE IF NOT EXISTS quarantined_memories (memory_id TEXT PRIMARY KEY, reason TEXT, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memory_verification_records (memory_id TEXT PRIMARY KEY, original_hash TEXT NOT NULL, current_hash TEXT NOT NULL, verified INTEGER NOT NULL, checked_at INTEGER NOT NULL);
    `);
    this.db.prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(CURRENT_SCHEMA_VERSION, Date.now());
    this.db.exec(`PRAGMA user_version=${CURRENT_SCHEMA_VERSION};`);
  }

  private checkIntegrity(): void {
    const result = this.db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
    if (result && result.integrity_check && result.integrity_check !== 'ok') throw new Error(`SQLite integrity check failed: ${result.integrity_check}`);
  }
}

function ftsQuery(query: string): string { const tokens = query.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((token) => token.length > 1).slice(0, 16); return tokens.map((token) => `"${token.replace(/"/g, '""')}"`).join(' OR '); }
function keywordMatch(query: string, memory: MemoryRecord): boolean { const tokens = query.toLowerCase().split(/\W+/).filter((token) => token.length > 2); const text = `${memory.content} ${memory.statement} ${memory.tags.join(' ')}`.toLowerCase(); return tokens.some((token) => text.includes(token)); }
function projectVisible(memoryScope: MemoryScope, queryScope: MemoryScope): boolean {
  if (memoryScope.type === 'global') return true;
  const memoryProject = memoryScope.repositoryId ?? memoryScope.workspaceId ?? memoryScope.projectRoot ?? '';
  const queryProject = queryScope.repositoryId ?? queryScope.workspaceId ?? queryScope.projectRoot ?? '';
  if (memoryScope.type === 'task') return Boolean(queryScope.taskId && memoryScope.taskId === queryScope.taskId);
  return memoryProject === queryProject || !memoryProject || !queryProject;
}
