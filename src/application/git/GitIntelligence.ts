import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createTwoFilesPatch } from 'diff';

const execFileAsync = promisify(execFile);
const SNAPSHOT_LIMIT = 512_000;

export interface GitStatusSummary { branch: string; changedFiles: string[]; staged: string[]; unstaged: string[]; untracked: string[]; mergeConflicts: string[]; ahead?: number; behind?: number; }
export interface TrackedChange {
  taskId: string;
  path: string;
  before?: string;
  after?: string;
  baselineKnown: boolean;
  addedLines: number;
  removedLines: number;
  agentOwned: boolean;
  createdAt: number;
}

export class GitIntelligence {
  async status(root: string): Promise<GitStatusSummary> {
    const output = await git(root, ['status', '--porcelain=v1', '-b']);
    const lines = output.split(/\r?\n/).filter(Boolean);
    const branch = lines[0]?.replace(/^##\s*/, '') ?? '';
    const staged: string[] = [], unstaged: string[] = [], untracked: string[] = [], changedFiles: string[] = [], mergeConflicts: string[] = [];
    for (const line of lines.slice(1)) {
      const x = line[0] ?? ' ', y = line[1] ?? ' ', file = line.slice(3).split(' -> ').pop() ?? line.slice(3);
      changedFiles.push(file);
      if (x === '?' && y === '?') untracked.push(file);
      else { if (x !== ' ') staged.push(file); if (y !== ' ') unstaged.push(file); }
      if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) mergeConflicts.push(file);
    }
    return { branch, changedFiles, staged, unstaged, untracked, mergeConflicts };
  }

  async diff(root: string, file?: string): Promise<string> { return git(root, ['diff', '--no-color', ...(file ? ['--', file] : [])]); }
  async recentHistory(root: string, limit = 10): Promise<string[]> { return (await git(root, ['log', `-${limit}`, '--oneline'])).split(/\r?\n/).filter(Boolean); }
}

/**
 * Tracks only changes Orbit itself made, with a baseline captured before the
 * write. Rollback is per-file and refuses when the file no longer matches the
 * exact content Orbit wrote, so user edits are never overwritten. It never uses
 * `git reset`, `checkout`, `clean`, or force-push.
 */
export class AgentChangeTracker {
  private readonly baseline = new Map<string, string | undefined>();
  private readonly changes = new Map<string, TrackedChange>();

  constructor(private readonly storageFile?: string) {}

  async load(): Promise<void> {
    if (!this.storageFile) return;
    try {
      const raw = JSON.parse(await fs.readFile(this.storageFile, 'utf8')) as { schemaVersion?: number; changes?: TrackedChange[] };
      if (raw.schemaVersion !== 1 || !Array.isArray(raw.changes)) return;
      for (const change of raw.changes) {
        if (!change || typeof change.taskId !== 'string' || typeof change.path !== 'string') continue;
        this.changes.set(key(change.taskId, change.path), change);
      }
    } catch {
      // No prior snapshot, or an unreadable/corrupt file. Start clean.
    }
  }

  async captureBaseline(root: string, files: string[]): Promise<void> {
    for (const file of files) {
      if (this.baseline.has(file)) continue;
      try {
        this.baseline.set(file, await fs.readFile(path.resolve(root, file), 'utf8'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') this.baseline.set(file, undefined);
        else this.baseline.set(file, undefined);
      }
    }
  }

  async recordAgentChange(root: string, taskId: string, file: string): Promise<TrackedChange> {
    const known = this.baseline.has(file);
    const before = this.baseline.get(file);
    let after: string | undefined;
    try {
      after = await fs.readFile(path.resolve(root, file), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') after = undefined;
      else after = undefined;
    }
    const tooLarge = (before?.length ?? 0) > SNAPSHOT_LIMIT || (after?.length ?? 0) > SNAPSHOT_LIMIT;
    const diff = createTwoFilesPatch(file, file, before ?? '', after ?? '', 'before', 'after', { context: 0 });
    const { additions, deletions } = countDiff(diff);
    const change: TrackedChange = {
      taskId,
      path: file,
      before: tooLarge ? undefined : before,
      after: tooLarge ? undefined : after,
      baselineKnown: known,
      addedLines: additions,
      removedLines: deletions,
      agentOwned: known && !tooLarge,
      createdAt: Date.now(),
    };
    this.changes.set(key(taskId, file), change);
    await this.flush();
    return change;
  }

  list(taskId?: string): TrackedChange[] {
    return [...this.changes.values()].filter((change) => !taskId || change.taskId === taskId);
  }

  get(taskId: string, file: string): TrackedChange | undefined {
    return this.changes.get(key(taskId, file));
  }

  /** Safe rollback for verified agent-owned changes only. */
  async safeRollback(root: string, taskId: string): Promise<{ rolledBack: string[]; conflicts: string[] }> {
    const rolledBack: string[] = [], conflicts: string[] = [];
    for (const change of this.list(taskId)) {
      const result = await this.rollbackOne(root, change);
      if (result.ok) rolledBack.push(change.path);
      else conflicts.push(change.path);
    }
    return { rolledBack, conflicts };
  }

  async safeRollbackFile(root: string, taskId: string, file: string): Promise<{ ok: boolean; reason?: string }> {
    const change = this.get(taskId, file);
    if (!change) return { ok: false, reason: 'No tracked agent change for this file.' };
    return this.rollbackOne(root, change);
  }

  async remove(taskId: string, file: string): Promise<void> {
    this.changes.delete(key(taskId, file));
    await this.flush();
  }

  private async rollbackOne(root: string, change: TrackedChange): Promise<{ ok: boolean; reason?: string }> {
    if (!change.agentOwned) return { ok: false, reason: 'Change was not captured with a trustworthy baseline.' };
    const absolute = path.resolve(root, change.path);
    let current: string | undefined;
    try {
      current = await fs.readFile(absolute, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') current = undefined;
      else return { ok: false, reason: 'Current file could not be read.' };
    }
    if (current !== change.after) {
      return { ok: false, reason: 'File changed after Orbit wrote it; refusing to overwrite user changes.' };
    }
    try {
      if (change.before === undefined) {
        await fs.rm(absolute, { force: true });
      } else {
        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, change.before, 'utf8');
      }
      this.changes.delete(key(change.taskId, change.path));
      await this.flush();
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : 'Rollback failed.' };
    }
  }

  private async flush(): Promise<void> {
    if (!this.storageFile) return;
    try {
      await fs.mkdir(path.dirname(this.storageFile), { recursive: true });
      await fs.writeFile(
        this.storageFile,
        JSON.stringify({ schemaVersion: 1, changes: [...this.changes.values()] }),
        'utf8',
      );
    } catch {
      // Snapshot persistence is best-effort; in-memory rollback still works.
    }
  }
}

async function git(root: string, args: string[]): Promise<string> {
  const { stdout, stderr } = await execFileAsync('git', args, { cwd: root, timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  return `${stdout}${stderr ? `\n${stderr}` : ''}`.trim();
}

function key(taskId: string, file: string): string { return `${taskId}:${file.replace(/\\/g, '/')}`; }

function countDiff(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}
