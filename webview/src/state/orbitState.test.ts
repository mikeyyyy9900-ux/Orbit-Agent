import { describe, expect, it } from 'vitest';
import type { PublicState } from '@shared/protocol';
import { initialState, reducer } from './orbitState';

function state(overrides: Partial<PublicState> = {}): PublicState {
  return {
    config: { providers: [], models: [], defaults: {}, recentModelIds: [] },
    conversation: null,
    conversations: [],
    memoryFacts: [],
    skills: [],
    workspace: { name: 'Test', trusted: true, restrictedMode: false, isRemote: false, platform: 'test' },
    approvalMode: 'ask',
    running: false,
    pendingApproval: null,
    pendingQuestion: null,
    status: { phase: 'idle', label: 'Ready' },
    version: '0.1.0',
    hasAnyProvider: false,
    ready: true,
    ...overrides,
  };
}

describe('orbitState reducer', () => {
  it('hydrates from a host state event', () => {
    const next = reducer(initialState(), { type: 'hydrate', state: state() });
    expect(next.ready).toBe(true);
    expect(next.version).toBe('0.1.0');
  });

  it('creates an assistant message and accumulates streamed text', () => {
    let next = reducer(initialState(), {
      type: 'hydrate',
      state: state({
        conversation: {
          id: 'conv-1',
          title: 'Test',
          createdAt: 0,
          updatedAt: 0,
          mode: 'agent',
          messages: [],
        },
      }),
    });
    next = reducer(next, {
      type: 'host',
      event: { type: 'assistantStart', messageId: 'msg-1', conversationId: 'conv-1' },
    });
    expect(next.conversation?.messages[0]).toMatchObject({ id: 'msg-1', streaming: true });

    next = reducer(next, {
      type: 'host',
      event: { type: 'stream', conversationId: 'conv-1', messageId: 'msg-1', segmentId: 'seg-1', delta: 'Hello' },
    });
    next = reducer(next, {
      type: 'host',
      event: { type: 'stream', conversationId: 'conv-1', messageId: 'msg-1', segmentId: 'seg-1', delta: ' world' },
    });
    expect(next.conversation?.messages[0].text).toBe('Hello world');
    expect(next.conversation?.messages[0].textSegments?.map((segment) => segment.text)).toEqual(['Hello world']);
  });

  it('upserts tool updates by id and stores the plan', () => {
    let next = reducer(initialState(), {
      type: 'hydrate',
      state: state({
        conversation: {
          id: 'conv-1',
          title: 'Test',
          createdAt: 0,
          updatedAt: 0,
          mode: 'agent',
          messages: [{ id: 'msg-1', role: 'assistant', text: '', createdAt: 0, toolCalls: [] }],
        },
      }),
    });
    const base = {
      type: 'host' as const,
      event: {
        type: 'toolUpdate' as const,
        conversationId: 'conv-1',
        messageId: 'msg-1',
      },
    };
    next = reducer(next, {
      ...base,
      event: {
        ...base.event,
        tool: { id: 'tool-1', name: 'read_file', label: 'Read file', status: 'running' },
      },
    });
    next = reducer(next, {
      ...base,
      event: {
        ...base.event,
        tool: { id: 'tool-1', name: 'read_file', label: 'Read file', status: 'done', detail: 'ok' },
      },
    });
    expect(next.conversation?.messages[0].toolCalls).toHaveLength(1);
    expect(next.conversation?.messages[0].toolCalls?.[0].status).toBe('done');

    next = reducer(next, {
      type: 'host',
      event: {
        type: 'plan',
        conversationId: 'conv-1',
        plan: [{ id: 'step-1', title: 'Inspect', status: 'in_progress' }],
      },
    });
    expect(next.conversation?.plan?.[0].title).toBe('Inspect');
  });

  it('tracks approval requests and clears them when resolved', () => {
    let next = reducer(initialState(), { type: 'hydrate', state: state() });
    next = reducer(next, {
      type: 'host',
      event: {
        type: 'approval',
        request: {
          id: 'approval-1',
          kind: 'command',
          title: 'Run npm test',
          description: 'Run the test suite',
          createdAt: 0,
        },
      },
    });
    expect(next.pendingApproval?.id).toBe('approval-1');
    expect(next.status.phase).toBe('awaiting-approval');

    next = reducer(next, {
      type: 'host',
      event: { type: 'approvalResolved', approvalId: 'approval-1', approved: true },
    });
    expect(next.pendingApproval).toBeNull();
  });

  it('keeps only the four most recent toasts', () => {
    let next = initialState();
    for (let index = 0; index < 7; index += 1) {
      next = reducer(next, { type: 'toast', level: 'info', message: `Message ${index}` });
    }
    expect(next.toasts).toHaveLength(4);
    expect(next.toasts.at(-1)?.message).toBe('Message 6');
  });

  it('renders thinking, tools and answer text in the order the host emitted them', () => {
    let next = reducer(initialState(), {
      type: 'hydrate',
      state: state({
        conversation: {
          id: 'conv-1',
          title: 'Test',
          createdAt: 0,
          updatedAt: 0,
          mode: 'agent',
          messages: [],
        },
      }),
    });
    next = reducer(next, { type: 'host', event: { type: 'assistantStart', messageId: 'msg-1', conversationId: 'conv-1' } });

    next = reducer(next, {
      type: 'host',
      event: { type: 'reasoning', conversationId: 'conv-1', messageId: 'msg-1', blockId: 'block-1', delta: 'Reading first. ' },
    });
    next = reducer(next, {
      type: 'host',
      event: { type: 'reasoning', conversationId: 'conv-1', messageId: 'msg-1', blockId: 'block-1', delta: 'Then editing.' },
    });
    next = reducer(next, {
      type: 'host',
      event: { type: 'stream', conversationId: 'conv-1', messageId: 'msg-1', segmentId: 'seg-1', delta: 'I will edit it.' },
    });
    next = reducer(next, {
      type: 'host',
      event: {
        type: 'toolUpdate',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        tool: { id: 'tool-1', name: 'apply_patch', label: 'Applying patch', status: 'running' },
      },
    });
    next = reducer(next, {
      type: 'host',
      event: {
        type: 'toolUpdate',
        conversationId: 'conv-1',
        messageId: 'msg-1',
        tool: { id: 'tool-1', name: 'apply_patch', label: 'Applying patch', status: 'done', diff: '+1 -0' },
      },
    });
    next = reducer(next, {
      type: 'host',
      event: { type: 'reasoning', conversationId: 'conv-1', messageId: 'msg-1', blockId: 'block-2', delta: 'Verify now.' },
    });
    next = reducer(next, {
      type: 'host',
      event: { type: 'stream', conversationId: 'conv-1', messageId: 'msg-1', segmentId: 'seg-2', delta: 'Done and verified.' },
    });

    const message = next.conversation?.messages[0];
    expect(message?.timeline?.map((entry) => entry.kind)).toEqual([
      'reasoning',
      'text',
      'tool',
      'reasoning',
      'text',
    ]);
    expect(message?.textSegments?.map((segment) => segment.text)).toEqual(['I will edit it.', 'Done and verified.']);
    expect(message?.text).toBe('I will edit it.Done and verified.');
    expect(message?.toolCalls).toHaveLength(1);
    expect(message?.reasoningBlocks).toHaveLength(2);
  });
});
