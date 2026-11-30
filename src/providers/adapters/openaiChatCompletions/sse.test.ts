import { describe, expect, it } from 'vitest';
import { contentToText, extractDelta, parseSseStream } from './sse';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(chunks: string[]): Promise<string[]> {
  const events: string[] = [];
  for await (const event of parseSseStream(streamOf(chunks))) events.push(event);
  return events;
}

describe('parseSseStream', () => {
  it('parses standard data events and stops at [DONE]', async () => {
    const events = await collect([
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" world"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    expect(events).toEqual([
      '{"choices":[{"delta":{"content":"Hello"}}]}',
      '{"choices":[{"delta":{"content":" world"}}]}',
    ]);
  });

  it('handles fragmented chunks, CRLF, comments and multi-line data', async () => {
    const events = await collect([
      ': ping\r\n\r\ndata: {"a":',
      '1}\r\n\r\ndata: line1\r\ndata: line2\r\n\r\n',
    ]);
    expect(events).toEqual(['{"a":1}', 'line1\nline2']);
  });

  it('emits a trailing event without a blank line', async () => {
    const events = await collect(['data: {"done":true}\n']);
    expect(events).toEqual(['{"done":true}']);
  });
});

describe('extractDelta', () => {
  it('extracts text, reasoning, tool calls, finish reason and usage', () => {
    const delta = extractDelta({
      choices: [
        {
          delta: {
            content: [{ text: 'Hi' }, { text: ' there' }],
            reasoning_content: 'thinking',
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                function: { name: 'read_file', arguments: '{"path":"a.ts"}' },
              },
            ],
          },
          finish_reason: 'tool_calls',
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
    expect(delta.text).toBe('Hi there');
    expect(delta.reasoning).toBe('thinking');
    expect(delta.toolCalls?.[0]).toMatchObject({
      index: 0,
      id: 'call_1',
      name: 'read_file',
      arguments: '{"path":"a.ts"}',
    });
    expect(delta.finishReason).toBe('tool_calls');
    expect(delta.usage).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15 });
  });

  it('returns an empty delta for unrelated chunks', () => {
    expect(extractDelta({ id: 'chatcmpl-1' })).toEqual({});
  });
});

describe('contentToText', () => {
  it('supports strings, arrays and ignores other values', () => {
    expect(contentToText('plain')).toBe('plain');
    expect(contentToText(['a', { text: 'b' }, 42])).toBe('ab');
    expect(contentToText(null)).toBeUndefined();
  });
});
