import { describe, expect, it } from 'vitest';
import type { Memento } from 'vscode';
import { ConversationStore } from './conversationStore';

class MemoryMemento implements Memento {
  private data = new Map<string, unknown>();
  get<T>(key: string, fallback?: T): T | undefined { return (this.data.get(key) as T) ?? fallback; }
  async update(key: string, value: unknown): Promise<void> { this.data.set(key, value); }
  keys(): readonly string[] { return [...this.data.keys()]; }
  setKeysForSync(_keys: readonly string[]): void {}
}

describe('ConversationStore.branch', () => {
  it('creates an independent copy with fresh ids and preserved history', async () => {
    const store = new ConversationStore(new MemoryMemento());
    const created = await store.create('agent');
    const source = await store.save({
      ...created,
      messages: [
        { id: 'm1', role: 'user', text: 'hello', createdAt: Date.now(), mode: 'agent' },
      ],
    });
    const original = store.get(source.id)!;

    const branched = await store.branch(source.id);
    expect(branched).toBeDefined();
    expect(branched!.id).not.toBe(source.id);
    expect(branched!.title).toContain('(branch)');
    expect(branched!.messages.length).toBe(original.messages.length);
    expect(branched!.messages[0]?.id).not.toBe(original.messages[0]?.id);
    expect(branched!.messages[0]?.text).toBe('hello');

    // Independent: editing the branch does not affect the source.
    await store.save({ ...branched!, messages: [...branched!.messages, { id: 'm2', role: 'user', text: 'only on branch', createdAt: Date.now(), mode: 'agent' }] });
    expect(store.get(source.id)!.messages.length).toBe(original.messages.length);
    expect(store.get(branched!.id)!.messages.length).toBe(original.messages.length + 1);
  });

  it('returns undefined for a missing conversation', async () => {
    const store = new ConversationStore(new MemoryMemento());
    expect(await store.branch('missing')).toBeUndefined();
  });
});
