import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../shared/protocol';
import { computeContextBudget, estimateTokens, formatTokenCount, trimHistory, truncateToTokens } from './tokenBudget';

function message(id: string, text: string): ChatMessage {
  return { id, role: 'assistant', text, createdAt: 0 };
}

describe('estimateTokens', () => {
  it('returns a conservative rounded estimate', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('a'.repeat(35))).toBe(10);
  });
});

describe('computeContextBudget', () => {
  it('reserves output, safety, and system/tool tokens', () => {
    const budget = computeContextBudget({
      contextWindowTokens: 100_000,
      maxOutputTokens: 8_000,
      safetyMargin: 0.1,
      reservedSystemTokens: 1_000,
      reservedToolTokens: 500,
    });
    expect(budget.safetyTokens).toBe(10_000);
    expect(budget.reservedTokens).toBe(1_500);
    expect(budget.inputBudget).toBe(80_500);
    expect(budget.estimated).toBe(true);
  });

  it('clamps the safety margin and keeps a floor', () => {
    const budget = computeContextBudget({
      contextWindowTokens: 1_000,
      maxOutputTokens: 999,
      safetyMargin: 0.9,
    });
    expect(budget.inputBudget).toBeGreaterThanOrEqual(512);
  });
});

describe('truncateToTokens', () => {
  it('keeps short text unchanged and marks truncated text', () => {
    expect(truncateToTokens('hello', 100)).toEqual({ text: 'hello', truncated: false });
    const result = truncateToTokens('a'.repeat(1000), 10);
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThan(1000);
  });
});

describe('trimHistory', () => {
  const messages = [
    message('1', 'oldest '.repeat(100)),
    message('2', 'middle '.repeat(100)),
    message('3', 'newest '.repeat(100)),
  ];

  it('keeps the newest messages that fit', () => {
    const result = trimHistory(messages, 250);
    expect(result.messages.at(-1)?.id).toBe('3');
    expect(result.includedTokens).toBeLessThanOrEqual(250);
    expect(result.truncated).toBe(true);
  });

  it('keeps everything when the budget is generous', () => {
    const result = trimHistory(messages, 10_000);
    expect(result.messages).toHaveLength(3);
    expect(result.droppedMessages).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('reserves tokens for the current turn', () => {
    const result = trimHistory(messages, 150, { reserveForCurrentTurn: 150 });
    expect(result.messages).toHaveLength(0);
  });
});

describe('formatTokenCount', () => {
  it('formats thousands and millions', () => {
    expect(formatTokenCount(undefined)).toBe('—');
    expect(formatTokenCount(999)).toBe('999');
    expect(formatTokenCount(1_500)).toBe('1.5k');
    expect(formatTokenCount(2_000_000)).toBe('2.0M');
  });
});
