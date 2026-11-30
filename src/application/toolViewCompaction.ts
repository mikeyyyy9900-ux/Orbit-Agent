import type { ChatMessage, ToolCallView } from '../shared/protocol';

/**
 * Tool arguments can contain whole files (`create_or_edit_file.content`) or
 * large patch bodies (`apply_patch.edits`). Persisting or broadcasting those
 * verbatim makes a single run several megabytes, which stalls VS Code's
 * extension-host storage bridge. The UI only needs the path, a short preview
 * and the rendered diff, so keep those and drop the bulk.
 */
const MAX_ARG_STRING = 2_000;
const MAX_ARG_ARRAY = 20;
const MAX_TOOL_SUMMARY = 500;
const MAX_TOOL_DETAIL = 8_000;
const MAX_TOOL_DIFF = 8_000;
const MAX_STORED_TOOL_SUMMARY = 300;
const MAX_STORED_TOOL_DETAIL = 2_000;
const MAX_MESSAGE_TEXT = 64_000;
const MAX_REASONING = 32_000;
const MAX_SEGMENT = 32_000;

export function compactToolArgs(
  args: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!args) return args;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (key === 'content' && typeof value === 'string') {
      next.contentPreview = value.slice(0, 500);
      next.contentChars = value.length;
      continue;
    }
    if (key === 'edits' && Array.isArray(value)) {
      next.editCount = value.length;
      continue;
    }
    if (typeof value === 'string') {
      next[key] = truncate(value, MAX_ARG_STRING);
      continue;
    }
    if (Array.isArray(value)) {
      next[key] = value.slice(0, MAX_ARG_ARRAY).map((item) =>
        typeof item === 'string' ? truncate(item, MAX_ARG_STRING) : item,
      );
      continue;
    }
    if (value && typeof value === 'object') {
      // Keep small structured arguments; replace unexpectedly huge ones with
      // a size marker so the record stays bounded.
      let serialized = '';
      try {
        serialized = JSON.stringify(value);
      } catch {
        serialized = '';
      }
      next[key] =
        serialized.length > MAX_ARG_STRING
          ? { truncated: true, chars: serialized.length }
          : value;
      continue;
    }
    next[key] = value;
  }
  return next;
}

export function compactToolView(tool: ToolCallView): ToolCallView {
  return {
    ...tool,
    args: compactToolArgs(tool.args),
    summary: truncate(tool.summary, MAX_TOOL_SUMMARY),
    detail: truncate(tool.detail, MAX_TOOL_DETAIL),
    diff: truncate(tool.diff, MAX_TOOL_DIFF),
  };
}

/**
 * Execution records are diagnostics, not the diff viewer. They keep counts and
 * short summaries so a long run cannot turn the workspace memento into
 * megabytes of duplicated patch text.
 */
export function compactStoredToolView(tool: ToolCallView): ToolCallView {
  return {
    ...tool,
    args: compactToolArgs(tool.args),
    summary: truncate(tool.summary, MAX_STORED_TOOL_SUMMARY),
    detail: truncate(tool.detail, MAX_STORED_TOOL_DETAIL),
    diff: undefined,
  };
}

export function compactMessageForStorage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    text: truncate(message.text, MAX_MESSAGE_TEXT) ?? '',
    reasoning: truncate(message.reasoning, MAX_REASONING),
    reasoningBlocks: message.reasoningBlocks?.map((block) => ({
      ...block,
      text: truncate(block.text, MAX_SEGMENT) ?? '',
    })),
    textSegments: message.textSegments?.map((segment) => ({
      ...segment,
      text: truncate(segment.text, MAX_SEGMENT) ?? '',
    })),
    toolCalls: message.toolCalls?.map(compactToolView),
  };
}

function truncate(value: string | undefined, max: number): string | undefined {
  if (value === undefined) return undefined;
  return value.length > max ? `${value.slice(0, max)}\n… truncated` : value;
}
