import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AgentChangeTracker } from './GitIntelligence';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orbit-git-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('AgentChangeTracker safe rollback', () => {
  it('restores a modified file to its original content', async () => {
    const file = 'a.txt';
    writeFileSync(join(root, file), 'original', 'utf8');
    const tracker = new AgentChangeTracker();
    await tracker.captureBaseline(root, [file]);
    writeFileSync(join(root, file), 'orbit-change', 'utf8');
    await tracker.recordAgentChange(root, 'task1', file);
    const result = await tracker.safeRollbackFile(root, 'task1', file);
    expect(result.ok).toBe(true);
    expect(readFileSync(join(root, file), 'utf8')).toBe('original');
  });

  it('removes a file Orbit created', async () => {
    const file = 'new.txt';
    const tracker = new AgentChangeTracker();
    await tracker.captureBaseline(root, [file]); // does not exist yet
    writeFileSync(join(root, file), 'orbit-created', 'utf8');
    await tracker.recordAgentChange(root, 'task1', file);
    const result = await tracker.safeRollbackFile(root, 'task1', file);
    expect(result.ok).toBe(true);
    expect(existsSync(join(root, file))).toBe(false);
  });

  it('refuses to overwrite a user edit made after Orbit', async () => {
    const file = 'a.txt';
    writeFileSync(join(root, file), 'original', 'utf8');
    const tracker = new AgentChangeTracker();
    await tracker.captureBaseline(root, [file]);
    writeFileSync(join(root, file), 'orbit-change', 'utf8');
    await tracker.recordAgentChange(root, 'task1', file);
    writeFileSync(join(root, file), 'user-edit', 'utf8');
    const result = await tracker.safeRollbackFile(root, 'task1', file);
    expect(result.ok).toBe(false);
    expect(readFileSync(join(root, file), 'utf8')).toBe('user-edit');
  });

  it('refuses rollback without a trustworthy baseline', async () => {
    const file = 'a.txt';
    writeFileSync(join(root, file), 'x', 'utf8');
    const tracker = new AgentChangeTracker();
    // No captureBaseline called -> baseline unknown.
    await tracker.recordAgentChange(root, 'task1', file);
    const change = tracker.get('task1', file)!;
    expect(change.agentOwned).toBe(false);
    expect((await tracker.safeRollbackFile(root, 'task1', file)).ok).toBe(false);
  });

  it('records diff line counts and kind', async () => {
    const file = join('sub', 'a.txt');
    mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, file), 'line1\nline2\nline3', 'utf8');
    const tracker = new AgentChangeTracker();
    await tracker.captureBaseline(root, [file.replace(/\\/g, '/')]);
    writeFileSync(join(root, file), 'line1\nchanged\nline3\nline4', 'utf8');
    const change = await tracker.recordAgentChange(root, 'task1', file.replace(/\\/g, '/'));
    expect(change.addedLines).toBeGreaterThanOrEqual(1);
    expect(change.removedLines).toBeGreaterThanOrEqual(1);
  });
});
