import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SelfLearningEngine } from './SelfLearningEngine';
import { SelfLearningMemoryStore } from './MemoryStore';
import { MemoryRetriever } from './MemoryRetriever';
import type { SelfLearningMemory } from './types';
import { MemoryIntegrityService } from './MemoryIntegrityService';

function temp() { return mkdtempSync(join(tmpdir(), 'orbit-memory-remediation-')); }

describe('memory scope isolation', () => {
  it('clearProject removes only the current project and preserves global and other projects', async () => {
    const rootA = temp();
    const rootB = temp();
    const storeRoot = temp();
    try {
      const store = new SelfLearningMemoryStore(join(storeRoot, 'mem'));
      const a = new SelfLearningEngine(store, rootA);
      const b = new SelfLearningEngine(store, rootB);
      await a.rememberExplicit('Project A decision', { type: 'workspace', projectRoot: rootA, workspaceId: `ws-${rootA}`, repositoryId: `ws-${rootA}` });
      await b.rememberExplicit('Project B decision', { type: 'workspace', projectRoot: rootB, workspaceId: `ws-${rootB}`, repositoryId: `ws-${rootB}` });
      await a.rememberExplicit('Global preference');
      const before = store.list();
      expect(before.some((m) => m.content.includes('Project A decision'))).toBe(true);
      expect(before.some((m) => m.content.includes('Project B decision'))).toBe(true);
      expect(before.some((m) => m.content.includes('Global preference'))).toBe(true);

      const removed = await a.clearProject();
      expect(removed).toBeGreaterThan(0);
      const after = store.list();
      expect(after.some((m) => m.content.includes('Project A decision'))).toBe(false);
      expect(after.some((m) => m.content.includes('Project B decision'))).toBe(true);
      expect(after.some((m) => m.content.includes('Global preference'))).toBe(true);
    } finally {
      rmSync(rootA, { recursive: true, force: true });
      rmSync(rootB, { recursive: true, force: true });
      rmSync(storeRoot, { recursive: true, force: true });
    }
  });
});

describe('strict memory token budget', () => {
  function memory(id: string, content: string, scopeType: 'workspace' | 'global' = 'workspace'): SelfLearningMemory {
    const result = {
      id,
      schemaVersion: 1,
      category: 'semantic-memory',
      kind: 'fact',
      content,
      statement: content,
      scope: { type: scopeType, workspaceId: 'ws-a', repositoryId: 'repo-a', projectRoot: 'D:/a' },
      source: { sourceClass: 'explicit-developer', trust: 'trusted', provenance: 'user-correction' },
      confidence: 0.9,
      importance: 0.9,
      verificationStatus: 'verified',
      trust: 'trusted',
      securityStatus: 'active',
      canAuthorizeActions: false,
      behavioralInstruction: false,
      tags: [],
      relatedMemoryIds: [],
      evidence: [],
      versions: [],
      originalHash: 'original',
      currentHash: 'current',
      createdAt: 1,
      updatedAt: 1,
    } as unknown as SelfLearningMemory;
    result.currentHash = new MemoryIntegrityService().computeHash(result);
    return result;
  }

  it('never lets the first oversized memory bypass the budget', async () => {
    const retriever = new MemoryRetriever();
    const huge = memory('huge', 'orbital ' .repeat(4000));
    const result = await retriever.retrieve('orbital', [huge], huge.scope, { tokenBudget: 100 });
    expect(result.memories).toHaveLength(0);
    expect(result.context).toBe('');
  });

  it('counts rendered metadata and skips a memory that does not fit', async () => {
    const retriever = new MemoryRetriever();
    const first = memory('first', 'React project uses Vitest for tests.');
    const second = memory('second', 'x'.repeat(600));
    const result = await retriever.retrieve('React Vitest tests', [first, second], first.scope, { tokenBudget: 200 });
    expect(result.memories.map((entry) => entry.memory.id)).toEqual(['first']);
  });
});
