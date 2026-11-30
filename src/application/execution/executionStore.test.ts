import { describe, expect, it } from 'vitest';
import type * as vscode from 'vscode';
import { ExecutionStore } from './executionStore';
import { ExecutionRecorder } from './executionRecorder';
import type { ExecutionRecord } from './orbitEvents';

function memento(): vscode.Memento {
  const values = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => { values.set(key, value); },
    keys: () => [...values.keys()],
  } as vscode.Memento;
}

function record(): ExecutionRecord {
  return {
    schemaVersion: 1,
    taskId: 'task-1',
    executionId: 'exec-1',
    conversationId: 'conv-1',
    userRequest: 'do work',
    mode: 'agent',
    state: 'RUNNING',
    strategy: 'FEATURE',
    events: [],
    toolCalls: [],
    approvals: [],
    recoveryAttempts: 0,
    createdFileRefs: [],
    modifiedFileRefs: [],
    deletedFileRefs: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('durable execution store', () => {
  it('persists versioned records and finds resumable tasks after restart', async () => {
    const state = memento();
    const store = new ExecutionStore(state);
    await store.save(record());
    const restored = new ExecutionStore(state);
    expect(restored.get('exec-1')?.schemaVersion).toBe(1);
    expect(restored.resumable('conv-1').map((item) => item.executionId)).toEqual(['exec-1']);
  });

  it('does not store credentials and never resumes completed/cancelled tasks', async () => {
    const store = new ExecutionStore(memento());
    await store.save({ ...record(), modelId: 'secret-token', state: 'COMPLETED' });
    expect(store.get('exec-1')?.modelId).toBeUndefined();
    expect(store.resumable()).toEqual([]);
  });

  it('is safe when no memento is available', async () => {
    const store = new ExecutionStore(undefined);
    expect(store.list()).toEqual([]);
    await store.save(record());
    expect(store.get('exec-1')).toBeUndefined();
  });
});

describe('ExecutionRecorder', () => {
  it('emits typed events and creates checkpoints without claiming workspace verification', async () => {
    const store = new ExecutionStore(memento());
    const recorder = new ExecutionRecorder(store, { conversationId: 'conv-1', userRequest: 'x', mode: 'agent' });
    recorder.transition('CLASSIFYING');
    recorder.transition('READY');
    recorder.transition('RUNNING');
    await recorder.checkpoint('test');
    expect(recorder.record.events.some((event) => event.type === 'CHECKPOINT_CREATED')).toBe(true);
    expect(recorder.record.state).toBe('RUNNING');
  });
});
