import { createHash } from 'node:crypto';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { redactSecrets } from '../../security/redaction';

export const LEARNING_SCHEMA_VERSION = 1;
const MEMENTO_KEY = 'orbit.learning.v1';
const MAX_LEARNINGS = 200;
const MAX_EXAMPLES = 3;
const MAX_TEXT = 400;

export type LearningSeverity = 'info' | 'warning' | 'critical';
export type LearningCategory =
  | 'tool-error'
  | 'approval-rejected'
  | 'cancelled'
  | 'loop'
  | 'verification'
  | 'provider'
  | 'user-correction'
  | 'recovery';

export interface LearningExample {
  at: number;
  summary: string;
}

export interface Learning {
  id: string;
  category: LearningCategory;
  tool?: string;
  code?: string;
  signature: string;
  rule: string;
  severity: LearningSeverity;
  count: number;
  firstSeen: number;
  lastSeen: number;
  /** Undefined means the lesson applies in every workspace. */
  workspaceRoot?: string;
  /** Stable fingerprint of the safe parts of tool arguments, used by the guard. */
  argsFingerprint?: string;
  examples: LearningExample[];
}

export interface LearningInput {
  category: LearningCategory;
  tool?: string;
  code?: string;
  signature: string;
  rule: string;
  severity?: LearningSeverity;
  workspaceRoot?: string;
  argsFingerprint?: string;
  evidence?: string;
}

export interface LearningGuardResult {
  blocked?: string;
  warning?: string;
}

interface PersistedLearnings {
  version: number;
  learnings: Learning[];
}

/**
 * Durable, bounded lessons learned from failures.
 *
 * Design goals: persist across sessions/reloads, deduplicate by stable
 * fingerprint, redact credentials, cap storage, never fabricate success, and
 * feed both the prompt and a pre-tool guard so the agent actually avoids
 * repeating known-bad actions. Memento is a fallback for tests/back-compat;
 * real hosts use `<globalStorage>/learning/learning.json` + `LEARNINGS.md`.
 */
export class LearningStore {
  private readonly root?: string;
  private readonly file?: string;
  private readonly indexFile?: string;
  /** Serializes writes so concurrent tool failures cannot lose lessons. */
  private mutationQueue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly state: vscode.Memento,
    storageRoot?: string,
  ) {
    this.root = storageRoot;
    if (storageRoot) {
      this.file = path.join(storageRoot, 'learning.json');
      this.indexFile = path.join(storageRoot, 'LEARNINGS.md');
    }
  }

  /** All lessons visible in a workspace: global lessons plus workspace lessons. */
  list(workspaceRoot?: string): Learning[] {
    const scope = normalizeRoot(workspaceRoot);
    return this.readAll()
      .filter((item) => !item.workspaceRoot || !scope || normalizeRoot(item.workspaceRoot) === scope)
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /** Compact prompt section. Only high-signal rules are injected. */
  context(workspaceRoot?: string, limit = 12): string {
    const items = this.list(workspaceRoot)
      .filter((item) => item.category !== 'user-correction' || item.severity !== 'info')
      .sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || b.count - a.count)
      .slice(0, Math.max(0, limit));
    if (items.length === 0) return '';
    return [
      'Lessons learned from previous runs in this environment. Follow them unless the user explicitly overrides them:',
      ...items.map((item) => `- ${item.rule} (seen ${item.count}x${item.tool ? `, tool: ${item.tool}` : ''})`),
    ].join('\n');
  }

  /**
   * Pre-tool guard. Blocks exact repeats of explicitly rejected or looped
   * actions; warns on repeated tool errors. It never grants authority.
   */
  guard(toolName: string, argsFingerprint: string | undefined, workspaceRoot?: string): LearningGuardResult {
    const matches = this.list(workspaceRoot).filter(
      (item) => item.tool === toolName && (!argsFingerprint || item.argsFingerprint === argsFingerprint),
    );
    const blocked = matches.find((item) =>
      (item.category === 'approval-rejected' || item.category === 'cancelled' || item.category === 'loop') &&
      (!argsFingerprint || item.argsFingerprint === argsFingerprint),
    );
    if (blocked) return { blocked: blocked.rule };
    const repeated = matches.find((item) => item.category === 'tool-error' && item.count >= 2);
    if (repeated) return { warning: repeated.rule };
    return {};
  }

  async record(input: LearningInput): Promise<Learning> {
    return this.enqueue(() => this.recordInternal(input));
  }

  private async recordInternal(input: LearningInput): Promise<Learning> {
    const now = Date.now();
    const signature = clean(input.signature, MAX_TEXT);
    const rule = clean(input.rule, MAX_TEXT);
    if (!signature || !rule) throw new Error('Learning signature and rule are required.');
    const workspaceRoot = input.workspaceRoot ? normalizeRoot(input.workspaceRoot) : undefined;
    const id = `learn-${stableHash([input.category, input.tool ?? '', input.code ?? '', signature, workspaceRoot ?? 'global']).slice(0, 16)}`;
    const all = this.readAll();
    const index = all.findIndex((item) => item.id === id);
    const evidence = input.evidence ? clean(input.evidence, 240) : undefined;
    let learning: Learning;
    if (index >= 0) {
      const existing = all[index];
      learning = {
        ...existing,
        rule,
        severity: higherSeverity(existing.severity, input.severity ?? 'warning'),
        count: existing.count + 1,
        lastSeen: now,
        argsFingerprint: input.argsFingerprint ?? existing.argsFingerprint,
        examples: evidence
          ? [...existing.examples.filter((item) => item.summary !== evidence), { at: now, summary: evidence }].slice(-MAX_EXAMPLES)
          : existing.examples,
      };
      all[index] = learning;
    } else {
      learning = {
        id,
        category: input.category,
        tool: input.tool,
        code: input.code,
        signature,
        rule,
        severity: input.severity ?? 'warning',
        count: 1,
        firstSeen: now,
        lastSeen: now,
        workspaceRoot,
        argsFingerprint: input.argsFingerprint,
        examples: evidence ? [{ at: now, summary: evidence }] : [],
      };
      all.push(learning);
    }
    const capped = all.sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_LEARNINGS);
    await this.write(capped);
    const persisted = this.readAll().find((item) => item.id === id);
    if (!persisted || persisted.count !== learning.count) {
      throw new Error('Learning was written but could not be read back; not stored.');
    }
    return learning;
  }

  async forget(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const all = this.readAll();
      const next = all.filter((item) => item.id !== id);
      if (next.length === all.length) return false;
      await this.write(next);
      return true;
    });
  }

  async clear(): Promise<void> {
    return this.enqueue(() => this.write([]));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(task, task);
    this.mutationQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Resolve once every queued mutation has settled. */
  settled(): Promise<unknown> { return this.mutationQueue; }

  private readAll(): Learning[] {
    if (this.file) {
      try {
        const parsed = JSON.parse(fsSync.readFileSync(this.file, 'utf8')) as PersistedLearnings | Learning[];
        const items = Array.isArray(parsed) ? parsed : parsed?.learnings;
        if (Array.isArray(items)) return items.filter(isLearning).slice(0, MAX_LEARNINGS);
      } catch { /* fall through to memento */ }
    }
    try {
      const raw = this.state.get<PersistedLearnings | Learning[]>(MEMENTO_KEY);
      const items = Array.isArray(raw) ? raw : raw?.learnings;
      return Array.isArray(items) ? items.filter(isLearning).slice(0, MAX_LEARNINGS) : [];
    } catch { return []; }
  }

  private async write(items: Learning[]): Promise<void> {
    const payload: PersistedLearnings = { version: LEARNING_SCHEMA_VERSION, learnings: items.slice(0, MAX_LEARNINGS) };
    if (this.file && this.root) {
      await fs.mkdir(this.root, { recursive: true });
      atomicWriteSync(this.file, `${JSON.stringify(payload, null, 2)}\n`);
      if (this.indexFile) atomicWriteSync(this.indexFile, markdownIndex(payload.learnings));
      return;
    }
    await this.state.update(MEMENTO_KEY, payload);
  }
}

/** Stable hash used for both lesson identity and safe argument fingerprints. */
export function stableHash(parts: Array<string | number | undefined>): string {
  return createHash('sha256').update(parts.map((part) => part ?? '').join('\u0000')).digest('hex');
}

function clean(value: string, max: number): string {
  return redactSecrets(String(value ?? '')).replace(/\s+/g, ' ').trim().slice(0, max);
}
function normalizeRoot(root?: string): string {
  if (!root) return '';
  return path.resolve(root).toLowerCase().replace(/[\\/]+$/, '');
}
function severityRank(severity: LearningSeverity): number {
  return severity === 'critical' ? 3 : severity === 'warning' ? 2 : 1;
}
function higherSeverity(a: LearningSeverity, b: LearningSeverity): LearningSeverity {
  return severityRank(a) >= severityRank(b) ? a : b;
}
function isLearning(value: unknown): value is Learning {
  const item = value as Partial<Learning>;
  return Boolean(item && typeof item.id === 'string' && typeof item.rule === 'string' && typeof item.count === 'number');
}
function atomicWriteSync(file: string, contents: string): void {
  const tmp = `${file}.tmp`;
  fsSync.writeFileSync(tmp, contents);
  fsSync.renameSync(tmp, file);
}
function markdownIndex(items: Learning[]): string {
  const lines = [
    '# Learnings',
    '',
    'Durable lessons recorded by Orbit from failed or rejected actions. Rules are injected into the agent prompt and a subset are enforced by the pre-tool guard.',
    '',
  ];
  for (const item of items.slice(0, MAX_LEARNINGS)) {
    lines.push(`- **[${item.severity}] ${item.category}${item.tool ? ` · ${item.tool}` : ''}** ×${item.count} — ${item.rule}`);
  }
  return `${lines.join('\n')}\n`;
}
