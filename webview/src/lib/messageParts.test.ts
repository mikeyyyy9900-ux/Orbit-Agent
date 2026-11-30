import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@shared/protocol';
import { partsOf } from './messageParts';

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    role: 'assistant',
    text: '',
    createdAt: 0,
    ...overrides,
  };
}

describe('partsOf', () => {
  it('interleaves thinking, prose and tool rows in the recorded order', () => {
    const parts = partsOf(
      message({
        text: 'I will edit it.Done.',
        reasoningBlocks: [
          { id: 'r-1', text: 'Read first.', startedAt: 0, endedAt: 1 },
          { id: 'r-2', text: 'Verify now.', startedAt: 4, endedAt: 5 },
        ],
        textSegments: [
          { id: 's-1', text: 'I will edit it.' },
          { id: 's-2', text: 'Done.' },
        ],
        toolCalls: [{ id: 't-1', name: 'apply_patch', label: 'Applying patch', status: 'done' }],
        timeline: [
          { kind: 'reasoning', refId: 'r-1' },
          { kind: 'text', refId: 's-1' },
          { kind: 'tool', refId: 't-1' },
          { kind: 'reasoning', refId: 'r-2' },
          { kind: 'text', refId: 's-2' },
        ],
      }),
    );

    expect(parts.map((part) => part.kind)).toEqual(['reasoning', 'text', 'tool', 'reasoning', 'text']);
    const thoughts = parts.filter((part) => part.kind === 'reasoning');
    expect(thoughts.map((part) => part.kind === 'reasoning' && part.index)).toEqual([0, 1]);
    expect(thoughts.every((part) => part.kind === 'reasoning' && part.total === 2)).toBe(true);
    const texts = parts.filter((part) => part.kind === 'text');
    expect(texts.map((part) => (part.kind === 'text' ? [part.text, part.isLast] : null))).toEqual([
      ['I will edit it.', false],
      ['Done.', true],
    ]);
  });

  it('marks only the final text part so the streaming caret does not duplicate', () => {
    const parts = partsOf(
      message({
        streaming: true,
        textSegments: [{ id: 's-1', text: 'Partial answer' }],
        timeline: [{ kind: 'text', refId: 's-1' }],
      }),
    );
    expect(parts).toHaveLength(1);
    expect(parts[0].kind === 'text' && parts[0].isLast).toBe(true);
  });

  it('skips timeline entries whose content is gone', () => {
    const parts = partsOf(
      message({
        reasoningBlocks: [{ id: 'r-1', text: 'Kept.', startedAt: 0 }],
        timeline: [
          { kind: 'reasoning', refId: 'r-1' },
          { kind: 'tool', refId: 'missing-tool' },
          { kind: 'text', refId: 'missing-segment' },
        ],
      }),
    );
    expect(parts.map((part) => part.kind)).toEqual(['reasoning']);
  });

  it('falls back to grouped order for messages stored before timelines existed', () => {
    const parts = partsOf(
      message({
        text: 'The whole answer.',
        reasoning: 'A single old thought.',
        toolCalls: [{ id: 't-1', name: 'read_file', label: 'Reading file', status: 'done' }],
      }),
    );
    expect(parts.map((part) => part.kind)).toEqual(['reasoning', 'tool', 'text']);
  });
});
