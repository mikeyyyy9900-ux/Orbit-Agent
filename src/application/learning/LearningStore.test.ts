import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LearningStore } from './LearningStore';
import { toolArgsFingerprint, toolLearning, userCorrectionLearning } from './LearningEngine';

function memento() {
  const values = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => { values.set(key, value); },
  } as never;
}

describe('LearningStore', () => {
  it('persists deduplicated lessons across instances with a readable index', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-learning-'));
    try {
      const root = join(tmp, 'learning');
      const first = new LearningStore(memento(), root);
      const input = {
        category: 'tool-error' as const,
        tool: 'apply_patch',
        signature: 'oldText did not match exactly',
        rule: 'Read the current file and use an exact unique oldText before patching.',
        evidence: 'apply_patch failed on src/a.ts',
      };
      const created = await first.record(input);
      const repeated = await first.record(input);
      expect(created.id).toBe(repeated.id);
      expect(repeated.count).toBe(2);
      expect(repeated.examples.length).toBe(1);

      const second = new LearningStore(memento(), root);
      expect(second.list().length).toBe(1);
      expect(second.list()[0].count).toBe(2);
      expect(readFileSync(join(root, 'LEARNINGS.md'), 'utf8')).toContain('exact unique oldText');
      const payload = JSON.parse(readFileSync(join(root, 'learning.json'), 'utf8'));
      expect(payload.version).toBe(1);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it('redacts credential-like text before storing a lesson', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-learning-redact-'));
    try {
      const store = new LearningStore(memento(), join(tmp, 'learning'));
      const secret = 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234';
      const lesson = await store.record({
        category: 'provider',
        signature: `provider failed with ${secret}`,
        rule: `Never log ${secret}`,
        severity: 'critical',
      });
      expect(lesson.signature).not.toContain(secret);
      expect(lesson.rule).not.toContain(secret);
      expect(lesson.signature).toContain('redacted');
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it('bounds examples and total stored lessons', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-learning-caps-'));
    try {
      const store = new LearningStore(memento(), join(tmp, 'learning'));
      for (let index = 0; index < 5; index += 1) {
        await store.record({
          category: 'tool-error',
          tool: 'apply_patch',
          signature: 'same signature',
          rule: 'Same rule.',
          evidence: `example ${index}`,
        });
      }
      expect(store.list()[0].count).toBe(5);
      expect(store.list()[0].examples.length).toBe(3);

      for (let index = 0; index < 205; index += 1) {
        await store.record({ category: 'provider', signature: `unique ${index}`, rule: `Unique rule ${index}` });
      }
      expect(store.list().length).toBe(200);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  }, 10_000);

  it('scopes lessons and blocks exact repeats of rejected actions', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-learning-guard-'));
    try {
      const store = new LearningStore(memento(), join(tmp, 'learning'));
      await store.record({
        category: 'approval-rejected',
        tool: 'run_terminal_command',
        signature: 'user rejected command',
        rule: 'Do not retry this command unless the user asks.',
        severity: 'critical',
        workspaceRoot: join(tmp, 'repo'),
        argsFingerprint: 'abc123',
      });
      expect(store.guard('run_terminal_command', 'abc123', join(tmp, 'repo')).blocked).toContain('Do not retry');
      expect(store.guard('run_terminal_command', 'different', join(tmp, 'repo')).blocked).toBeUndefined();
      expect(store.guard('run_terminal_command', 'abc123', join(tmp, 'other')).blocked).toBeUndefined();
      expect(store.list(join(tmp, 'other'))).toHaveLength(0);
      expect(store.context(join(tmp, 'repo'))).toContain('Do not retry');
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it('supports forgetting and clearing lessons', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-learning-clear-'));
    try {
      const store = new LearningStore(memento(), join(tmp, 'learning'));
      const lesson = await store.record({
        category: 'verification',
        signature: 'tests failed',
        rule: 'Run tests before claiming completion.',
      });
      expect(await store.forget(lesson.id)).toBe(true);
      expect(store.list()).toHaveLength(0);
      await store.record({ category: 'loop', signature: 'loop', rule: 'Change approach after repeated calls.' });
      await store.clear();
      expect(store.list()).toHaveLength(0);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
});

describe('LearningEngine', () => {
  it('turns rejections into critical lessons without storing file content', () => {
    const args = { path: 'src/a.ts', content: 'very secret file body' };
    const tool = {
      id: 'call-1',
      name: 'apply_patch',
      label: 'Applying patch',
      status: 'rejected' as const,
      detail: 'Rejected by user',
      args,
    };
    const lesson = toolLearning(tool)!;
    expect(lesson.category).toBe('approval-rejected');
    expect(lesson.severity).toBe('critical');
    expect(lesson.argsFingerprint).toBe(toolArgsFingerprint('apply_patch', args));
    expect(JSON.stringify(lesson)).not.toContain('very secret file body');
  });

  it('only records explicit user corrections', () => {
    expect(userCorrectionLearning("Don't delete that file again")?.category).toBe('user-correction');
    expect(userCorrectionLearning('Please continue with the plan')).toBeUndefined();
  });
});
