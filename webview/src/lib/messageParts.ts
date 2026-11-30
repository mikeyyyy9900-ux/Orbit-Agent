import type { ChatMessage, ReasoningBlock, ToolCallView } from '@shared/protocol';

export type RenderedPart =
  | { key: string; kind: 'reasoning'; block: ReasoningBlock; index: number; total: number }
  | { key: string; kind: 'tool'; tool: ToolCallView }
  | { key: string; kind: 'text'; text: string; isLast: boolean };

/**
 * Walks the timeline recorded by the extension host so thinking, tool rows and
 * prose appear in the order the model produced them. Messages stored before
 * timelines existed carry no chronology, so they fall back to grouped order.
 */
export function partsOf(message: ChatMessage): RenderedPart[] {
  const reasoning = message.reasoningBlocks ?? [];
  const tools = message.toolCalls ?? [];
  const segments = message.textSegments ?? [];
  const timeline = message.timeline ?? [];

  if (timeline.length === 0) {
    const fallback: RenderedPart[] = [
      ...reasoning.map((block, index) => ({
        key: block.id,
        kind: 'reasoning' as const,
        block,
        index,
        total: reasoning.length,
      })),
      ...tools.map((tool) => ({ key: tool.id, kind: 'tool' as const, tool })),
    ];
    if (reasoning.length === 0 && message.reasoning) {
      fallback.unshift({
        key: 'legacy-reasoning',
        kind: 'reasoning',
        block: {
          id: 'legacy-reasoning',
          text: message.reasoning,
          startedAt: message.createdAt,
          endedAt: message.streaming ? undefined : message.createdAt,
        },
        index: 0,
        total: 1,
      });
    }
    if (message.text) fallback.push({ key: 'legacy-text', kind: 'text', text: message.text, isLast: true });
    return fallback;
  }

  const thoughtTotal = timeline.filter((entry) => entry.kind === 'reasoning').length;
  let lastTextRef = '';
  for (const entry of timeline) {
    if (entry.kind === 'text') lastTextRef = entry.refId;
  }

  let thoughtIndex = -1;
  const parts: RenderedPart[] = [];
  for (const entry of timeline) {
    if (entry.kind === 'reasoning') {
      const block = reasoning.find((item) => item.id === entry.refId);
      if (!block) continue;
      thoughtIndex += 1;
      parts.push({ key: block.id, kind: 'reasoning', block, index: thoughtIndex, total: thoughtTotal });
      continue;
    }
    if (entry.kind === 'tool') {
      const tool = tools.find((item) => item.id === entry.refId);
      if (tool) parts.push({ key: tool.id, kind: 'tool', tool });
      continue;
    }
    const segment = segments.find((item) => item.id === entry.refId);
    if (!segment?.text) continue;
    parts.push({ key: segment.id, kind: 'text', text: segment.text, isLast: segment.id === lastTextRef });
  }
  return parts;
}
