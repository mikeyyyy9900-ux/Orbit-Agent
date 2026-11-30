import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MemoryStore } from './memoryStore';

function memento(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => { values.set(key, value); },
  };
}

describe('MemoryStore', () => {
  it('persists facts across store instances and scopes them to a workspace', async () => {
    const state = memento();
    const first = new MemoryStore(state as never);
    await first.add('Use tabs, not spaces.', '/repo/a');
    await first.add('Deploy on Fridays.', '/repo/b');

    const second = new MemoryStore(state as never);
    expect(second.list('/repo/a').map((fact) => fact.text)).toEqual(['Use tabs, not spaces.']);
    expect(second.list().map((fact) => fact.text)).toHaveLength(2);
  });

  it('deletes and clears facts', async () => {
    const state = memento();
    const store = new MemoryStore(state as never);
    const fact = await store.add('Prefer small PRs.');
    expect(store.list()).toHaveLength(1);
    await store.delete(fact.id);
    expect(store.list()).toHaveLength(0);
    await store.add('Another fact.');
    await store.clear();
    expect(store.list()).toHaveLength(0);
  });

  it('rejects empty facts', async () => {
    const store = new MemoryStore(memento() as never);
    await expect(store.add('   ')).rejects.toThrow('Memory text is required.');
  });

  it('persists markdown memory across store instances when a storage root is provided', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-memory-'));
    try {
      const first = new MemoryStore(memento() as never, root);
      const fact = await first.add('Use pnpm, not npm.', '/repo');

      const second = new MemoryStore(memento() as never, root);
      expect(second.list('/repo').map((f) => f.text)).toContain('Use pnpm, not npm.');
      expect(existsSync(join(root, 'MEMORY.md'))).toBe(true);
      expect(existsSync(join(root, 'memory', `${fact.id}.md`))).toBe(true);
      expect(readFileSync(join(root, 'MEMORY.md'), 'utf8')).toContain('Use pnpm, not npm.');
      expect(readFileSync(join(root, 'memory', `${fact.id}.md`), 'utf8')).toContain('Use pnpm, not npm.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
