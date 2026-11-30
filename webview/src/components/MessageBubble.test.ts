import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@shared/protocol';
import { MessageBubble } from './MessageBubble';

vi.mock('@/lib/vscode', () => ({ rpc: vi.fn() }));

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    role: 'assistant',
    text: '',
    createdAt: 0,
    streaming: true,
    reasoningBlocks: [{ id: 'reason-1', text: 'A streamed thought.', startedAt: 0 }],
    timeline: [{ kind: 'reasoning', refId: 'reason-1' }],
    ...overrides,
  };
}

function render(value: ChatMessage): string {
  return renderToStaticMarkup(React.createElement(MessageBubble, { message: value }));
}

describe('MessageBubble thinking row', () => {
  /**
   * Catches the regression where ThinkingRow initializes its controlled
   * ToolRowBase state to true and exposes every thought without a click.
   */
  it('starts collapsed even while the thought is streaming', () => {
    const html = render(message());
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('aria-expanded="true"');
  });

  it('shows shimmering Thinking while the thought is active', () => {
    const html = render(message());
    expect(html).toContain('an-text-shimmer--active');
    expect(html).toContain('Thinking');
  });

  it('shows the elapsed seconds after the thought completes', () => {
    const html = render(
      message({
        streaming: false,
        reasoningBlocks: [{ id: 'reason-1', text: 'A finished thought.', startedAt: 1000, endedAt: 5000 }],
      }),
    );
    expect(html).toContain('Thought for 4s');
    expect(html).not.toContain('an-text-shimmer--active');
  });

  it('switches to the elapsed label while the answer is still streaming', () => {
    const html = render(
      message({
        streaming: true,
        reasoningBlocks: [{ id: 'reason-1', text: 'A finished thought.', startedAt: 1000, endedAt: 5000 }],
      }),
    );
    expect(html).toContain('Thought for 4s');
    expect(html).not.toContain('an-text-shimmer--active');
    expect(html).toContain('aria-expanded="false"');
  });
});
