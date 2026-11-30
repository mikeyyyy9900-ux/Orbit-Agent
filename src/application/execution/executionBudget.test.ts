import { describe, expect, it } from 'vitest';
import { defaultExecutionBudget, ExecutionBudgetTracker } from './executionBudget';

describe('execution budgets', () => {
  it('tracks tool calls, model requests and subagents', () => {
    const tracker = new ExecutionBudgetTracker({ ...defaultExecutionBudget(4), maxToolCalls: 1, maxModelRequests: 1, maxSubagents: 0 });
    tracker.recordToolCall();
    tracker.recordModelRequest();
    expect(tracker.exceededReason).toBeUndefined();
    tracker.recordToolCall();
    expect(tracker.exceededReason).toMatch(/tool calls/i);
    expect(() => tracker.assertNotExceeded()).toThrow();
  });

  it('does not expose a cumulative token budget', () => {
    // The old cap summed the prompt tokens of every tool-loop request and
    // failed normal long runs. Context-window trimming is the real safeguard.
    expect('maxEstimatedTokens' in defaultExecutionBudget()).toBe(false);
  });
});
