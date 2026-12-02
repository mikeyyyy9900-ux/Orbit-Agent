/**
 * Incremental Server-Sent Events parser for OpenAI-compatible streams.
 * Handles fragmented chunks, CRLF, comments, multiple data lines per event,
 * and the [DONE] sentinel.
 */
export async function* parseSseStream(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string, void, unknown> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let dataLines: string[] = [];

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        const event = consumeLine(line, dataLines);
        if (event !== undefined) {
          if (event === '[DONE]') return;
          yield event;
          dataLines = [];
        }
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.length > 0) {
      const line = buffer.replace(/\r$/, '');
      const event = consumeLine(line, dataLines);
      if (event !== undefined && event !== '[DONE]') yield event;
      dataLines = [];
    }
    if (dataLines.length > 0) {
      const event = dataLines.join('\n');
      if (event.trim() && event !== '[DONE]') yield event;
    }
  } finally {
    reader.releaseLock();
  }
}

function consumeLine(line: string, dataLines: string[]): string | undefined {
  if (line === '') {
    if (dataLines.length === 0) return undefined;
    return dataLines.join('\n');
  }
  if (line.startsWith(':')) return undefined;
  if (line.startsWith('data:')) {
    dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  // `event:`, `id:`, `retry:` and other fields are not needed by this protocol.
  return undefined;
}

export interface StreamDelta {
  text?: string;
  reasoning?: string;
  toolCalls?: Array<{
    index: number;
    id?: string;
    name?: string;
    arguments?: string;
  }>;
  finishReason?: string;
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    cachedInputTokens?: number;
    cacheCreationTokens?: number;
    reasoningTokens?: number;
  };
}

export function extractDelta(chunk: Record<string, unknown>): StreamDelta {
  const delta: StreamDelta = {};
  const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
  if (Array.isArray(choices) && choices.length > 0) {
    const choice = choices[0];
    const rawDelta = (choice.delta ?? {}) as Record<string, unknown>;
    delta.text = contentToText(rawDelta.content);
    const reasoning = rawDelta.reasoning ?? rawDelta.reasoning_content;
    if (typeof reasoning === 'string') delta.reasoning = reasoning;
    const toolCalls = rawDelta.tool_calls as Array<Record<string, unknown>> | undefined;
    if (Array.isArray(toolCalls)) {
      delta.toolCalls = toolCalls.map((call, position) => {
        const fn = (call.function ?? {}) as Record<string, unknown>;
        return {
          index: typeof call.index === 'number' ? call.index : position,
          id: typeof call.id === 'string' ? call.id : undefined,
          name: typeof fn.name === 'string' ? fn.name : undefined,
          arguments: typeof fn.arguments === 'string' ? fn.arguments : undefined,
        };
      });
    }
    if (typeof choice.finish_reason === 'string') delta.finishReason = choice.finish_reason;
  }
  const usage = chunk.usage as Record<string, unknown> | undefined;
  if (usage) {
    const details = (usage.prompt_tokens_details ?? usage.input_tokens_details ?? {}) as Record<string, unknown>;
    const cachedInputTokens = numeric(details.cached_tokens);
    const cacheCreationTokens = numeric(details.cache_creation_input_tokens ?? usage.cache_creation_input_tokens);
    const reasoningTokens = numeric(usage.reasoning_tokens ?? details.reasoning_tokens);
    delta.usage = {
      promptTokens: numeric(usage.prompt_tokens ?? usage.input_tokens),
      completionTokens: numeric(usage.completion_tokens ?? usage.output_tokens),
      totalTokens: numeric(usage.total_tokens),
      ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
      ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    };
  }
  return delta;
}

export function contentToText(content: unknown): string | undefined {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>;
          if (typeof record.text === 'string') return record.text;
        }
        return '';
      })
      .join('');
    return text || undefined;
  }
  return undefined;
}

function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
