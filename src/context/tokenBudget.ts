import type { ChatMessage } from '../shared/protocol';

export const CHARS_PER_TOKEN = 3.5;

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export interface ContextBudgetInput {
  contextWindowTokens: number;
  maxOutputTokens: number;
  safetyMargin?: number;
  reservedSystemTokens?: number;
  reservedToolTokens?: number;
}

export interface ContextBudget {
  contextWindowTokens: number;
  maxOutputTokens: number;
  safetyTokens: number;
  reservedTokens: number;
  inputBudget: number;
  estimated: true;
}

export function computeContextBudget(input: ContextBudgetInput): ContextBudget {
  const safetyMargin = Math.min(0.4, Math.max(0.05, input.safetyMargin ?? 0.15));
  const safetyTokens = Math.ceil(input.contextWindowTokens * safetyMargin);
  const reservedTokens = (input.reservedSystemTokens ?? 1200) + (input.reservedToolTokens ?? 900);
  const inputBudget = Math.max(
    512,
    input.contextWindowTokens - input.maxOutputTokens - safetyTokens - reservedTokens,
  );
  return {
    contextWindowTokens: input.contextWindowTokens,
    maxOutputTokens: input.maxOutputTokens,
    safetyTokens,
    reservedTokens,
    inputBudget,
    estimated: true,
  };
}

export function truncateToTokens(text: string, maxTokens: number): { text: string; truncated: boolean } {
  const maxChars = Math.max(0, Math.floor(maxTokens * CHARS_PER_TOKEN));
  if (text.length <= maxChars) return { text, truncated: false };
  const slice = text.slice(0, Math.max(0, maxChars - 40));
  return {
    text: `${slice}\n\n[… truncated to fit the model context window …]`,
    truncated: true,
  };
}

export interface TrimHistoryResult {
  messages: ChatMessage[];
  includedTokens: number;
  droppedMessages: number;
  truncated: boolean;
}

/**
 * Keeps the newest messages that fit the budget. System/tool reserve is handled
 * by the caller. The estimate is intentionally conservative and labelled as an
 * estimate in the UI.
 */
export function trimHistory(
  messages: ChatMessage[],
  inputBudget: number,
  options?: { reserveForCurrentTurn?: number },
): TrimHistoryResult {
  const reserve = options?.reserveForCurrentTurn ?? 0;
  const available = Math.max(0, inputBudget - reserve);
  const kept: ChatMessage[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const cost = estimateTokens(message.text) + 8;
    if (used + cost > available) break;
    used += cost;
    kept.unshift(message);
  }
  return {
    messages: kept,
    includedTokens: used,
    droppedMessages: messages.length - kept.length,
    truncated: kept.length !== messages.length,
  };
}

export function formatTokenCount(tokens: number | undefined): string {
  if (tokens === undefined || Number.isNaN(tokens)) return '—';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens >= 10_000_000 ? 0 : 1)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(tokens >= 10_000 ? 0 : 1)}k`;
  return String(tokens);
}
