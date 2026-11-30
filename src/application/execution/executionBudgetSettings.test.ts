import { describe, expect, it } from 'vitest';
import { executionBudgetFromSettings } from './executionBudget';

describe('executionBudgetFromSettings', () => {
  it('uses defaults when nothing is configured', () => {
    const budget = executionBudgetFromSettings((_k, fallback) => fallback, 30);
    expect(budget.maxToolCalls).toBe(30);
    expect(budget.maxRetries).toBe(2);
    expect(budget.maxSubagents).toBe(4);
    expect(budget.maxDurationMs).toBe(15 * 60_000);
  });

  it('clamps out-of-range values into safe bounds', () => {
    const budget = executionBudgetFromSettings(() => 999999, 30);
    expect(budget.maxRetries).toBe(10);
    expect(budget.maxSubagents).toBe(20);
    expect(budget.maxToolCalls).toBe(500);
    expect(budget.maxCommandDurationMs).toBe(1800_000);
    expect(budget.maxDurationMs).toBe(240 * 60_000);
  });

  it('maps orbit setting keys', () => {
    const values: Record<string, number> = { maxCommandSeconds: 5, maxExecutionMinutes: 1 };
    const budget = executionBudgetFromSettings((k, fallback) => values[k] ?? fallback, 30);
    expect(budget.maxCommandDurationMs).toBe(5000);
    expect(budget.maxDurationMs).toBe(60_000);
    expect('maxEstimatedTokens' in budget).toBe(false);
  });
});
