import { describe, expect, it, vi } from 'vitest';
import { ExecutionBudgetTracker, defaultExecutionBudget } from './executionBudget';
import { VerificationController, extractAcceptanceCriteria } from './verification/VerificationController';
import { IndependentReviewer } from './verification/IndependentReviewer';
import {
  buildRecoveryMessage,
  selectRecoveryAction,
  transientBackoffMs,
} from './recovery/RecoveryService';
import { ExecutionRecorder } from './executionRecorder';
import { ExecutionStore } from './executionStore';
import { bindTool } from '../../tools/toolHelpers';
import { ProviderError } from '../../shared/errors';
import { z } from 'zod';

function tracker(overrides = {}) {
  return new ExecutionBudgetTracker({ ...defaultExecutionBudget(4), ...overrides });
}

describe('pre-operation execution budgets', () => {
  it('refuses a model/tool operation before it starts without consuming the budget', () => {
    const budget = tracker({ maxModelRequests: 1, maxToolCalls: 1 });
    expect(budget.canStart('model')).toBeUndefined();
    budget.recordModelRequest();
    expect(budget.canStart('model')).toMatch(/Maximum model requests exceeded/);
    expect(budget.modelRequests).toBe(1);
    expect(budget.canStart('tool')).toBeUndefined();
    budget.recordToolCall();
    expect(budget.canStart('tool')).toMatch(/Maximum tool calls exceeded/);
  });

  it('counts retries and rejects further work after the retry limit', () => {
    const budget = tracker({ maxRetries: 1 });
    budget.recordRetry();
    expect(budget.canStart('tool')).toBeUndefined();
    budget.recordRetry();
    expect(budget.canStart('tool')).toMatch(/Maximum retries exceeded/);
    expect(budget.exceededReason).toMatch(/Maximum retries exceeded/);
  });

  it('stops a tool before its side effect when the host denies admission', async () => {
    const sideEffect = vi.fn(async () => ({ ok: true }));
    const tool = bindTool({
      name: 'write_test_file',
      description: 'test',
      parameters: z.object({ path: z.string() }),
      label: 'Write',
      runtime: {
        canStartToolCall: () => 'Maximum tool calls exceeded (1/1).',
        emitTool: vi.fn(),
        signal: new AbortController().signal,
      } as never,
      run: sideEffect,
    });
    const result = await (tool as unknown as { execute: (input: unknown, ctx?: unknown) => Promise<{ success: boolean; error?: { code?: string } }> }).execute({ path: 'secret.txt' }, {});
    expect(result.success).toBe(false);
    expect((result as { error?: { code?: string } }).error?.code).toBe('budget-exceeded');
    expect(sideEffect).not.toHaveBeenCalled();
  });

  it('rejects tools disabled by an active skill before any side effect', async () => {
    const sideEffect = vi.fn(async () => ({ ok: true }));
    const tool = bindTool({
      name: 'run_terminal_command',
      description: 'test',
      parameters: z.object({ command: z.string() }),
      label: 'Terminal',
      runtime: {
        disallowedTools: ['run_terminal_command'],
        emitTool: vi.fn(),
        signal: new AbortController().signal,
      } as never,
      run: sideEffect,
    });
    const result = await (tool as unknown as { execute: (input: unknown, ctx?: unknown) => Promise<{ success: boolean }> }).execute({ command: 'echo hi' }, {});
    expect(result.success).toBe(false);
    expect(sideEffect).not.toHaveBeenCalled();
  });
});

describe('cancellation', () => {
  it('cancellation while awaiting approval does not execute the tool afterward', async () => {
    const sideEffect = vi.fn(async () => ({ ok: true }));
    const controller = new AbortController();
    const emitTool = vi.fn();
    const tool = bindTool({
      name: 'write_test_file',
      description: 'test',
      parameters: z.object({ path: z.string() }),
      label: 'Write',
      runtime: { emitTool, signal: controller.signal } as never,
      run: async (_args, _progress, runtime) => {
        await Promise.resolve();
        if (runtime.signal.aborted) throw new ProviderError('cancelled', 'cancelled before side effect');
        await sideEffect();
        return { ok: true };
      },
    });
    const pending = (tool as unknown as { execute: (input: unknown, ctx?: unknown) => Promise<{ success: boolean }> }).execute({ path: 'a' }, {});
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(ProviderError);
    expect(sideEffect).not.toHaveBeenCalled();
  });
});

describe('verification gating', () => {
  it('does not invent criteria from ordinary prose', () => {
    const criteria = extractAcceptanceCriteria('Fix the bug and add tests.\nAlso update docs; then commit.');
    expect(criteria).toHaveLength(1);
    expect(criteria[0]?.description).toContain('Fix the bug');
  });

  it('uses explicit checklist items only', () => {
    expect(extractAcceptanceCriteria('Fix bug\n- add tests\n- update docs')).toHaveLength(2);
  });

  it('keeps criteria unverified without criterion-specific evidence', () => {
    const controller = new VerificationController('Fix bug and add tests');
    const report = controller.verify([], [], []);
    expect(report.verified).toBe(false);
    expect(report.completionStatus).toBe('COMPLETE_WITH_UNVERIFIED_ITEMS');
    expect(controller.canComplete(report)).toBe(true);
  });

  it('marks a criterion passed only with evidence and fails closed on failures', () => {
    const controller = new VerificationController('run tests');
    controller.markPassed('criterion-1', '   ');
    expect(controller.list()[0]?.status).toBe('unverified');
    controller.markPassed('criterion-1', 'Executed checks: run_tests: done');
    let report = controller.verify([{ id: 't1', name: 'run_tests', status: 'done' } as never], [], []);
    expect(report.verified).toBe(true);
    expect(report.completionStatus).toBe('VERIFIED_COMPLETE');
    controller.markFailed('criterion-1', 'test output: failed');
    report = controller.verify([], [], []);
    expect(controller.canComplete(report)).toBe(false);
    expect(report.completionStatus).toBe('FAILED');
  });
});

describe('recovery strategy', () => {
  const base = {
    attemptedOperation: 'run_terminal_command(abcd)',
    fingerprint: 'abcd',
    reason: 'identical command repeated 3 times',
    actualError: 'exit 1',
    attempt: 1,
    maxAttempts: 3,
  };

  it('never retries denials or cancelled operations', () => {
    expect(selectRecoveryAction({ ...base, category: 'PERMISSION_DENIED' })).toBe('STOP');
    expect(selectRecoveryAction({ ...base, category: 'IRRECOVERABLE' })).toBe('STOP');
    expect(selectRecoveryAction({ ...base, category: 'UNKNOWN', attempt: 3 })).toBe('REQUEST_USER_INPUT');
  });

  it('chooses a materially different strategy for real failures', () => {
    expect(selectRecoveryAction({ ...base, category: 'INVALID_FILE_OPERATION' })).toBe('REREAD_FILE');
    expect(selectRecoveryAction({ ...base, category: 'TEST_FAILURE' })).toBe('RUN_TARGETED_DIAGNOSTIC');
    expect(selectRecoveryAction({ ...base, category: 'MODEL_INVALID_ACTION' })).toBe('REPLAN');
  });

  it('includes actionable context and bounded backoff', () => {
    const message = buildRecoveryMessage({ ...base, category: 'TEST_FAILURE' });
    expect(message).toContain('run_terminal_command');
    expect(message).toContain('Do not repeat');
    expect(message).toContain('Required inspection');
    expect(message).toContain('Remaining budget');
    expect(transientBackoffMs(2, () => 1)).toBeGreaterThan(transientBackoffMs(1, () => 0));
    expect(transientBackoffMs(20, () => 1)).toBeLessThanOrEqual(10_000);
  });
});

describe('state transition observability', () => {
  function recorder() {
    const store = { save: vi.fn(async () => undefined) } as unknown as ExecutionStore;
    return new ExecutionRecorder(store, {
      conversationId: 'c1',
      userRequest: 'fix bug',
      mode: 'agent',
    });
  }

  it('records rejected transitions and transaction metadata', () => {
    const r = recorder();
    r.emitRejectedTransition('COMPLETED');
    expect(r.record.events.some((event) => event.type === 'TASK_TRANSITION_REJECTED')).toBe(true);
    r.transition('CLASSIFYING', 'classification started', 'classifier', 'cp-1');
    const event = r.record.events.find((event) => event.type === 'TASK_STATE_CHANGED');
    expect(event).toMatchObject({ from: 'CREATED', to: 'CLASSIFYING', reason: 'classification started', relatedOperation: 'classifier', checkpointId: 'cp-1' });
  });
});

describe('independent reviewer', () => {
  it('parses structured findings instead of keywords', async () => {
    const review = await new IndependentReviewer('reviewer-model', async () => JSON.stringify({
      satisfied: true,
      findings: [{ severity: 'warning', file: 'src/a.ts', location: 'L10', finding: 'missing guard', evidence: 'diff line 10', suggestedCorrection: 'add guard' }],
      unverified: [],
    })).review({ userRequest: 'fix', changedFiles: ['src/a.ts'], diffSummary: '+line', toolCalls: [] });
    expect(review.satisfied).toBe(true);
    expect(review.findings[0]).toMatchObject({ severity: 'warning', file: 'src/a.ts', location: 'L10', evidence: 'diff line 10' });
  });

  it('fails closed on ambiguous, failed, or missing review', async () => {
    const ambiguous = await new IndependentReviewer('reviewer-model', async () => 'No critical issues; looks satisfied.').review({ userRequest: 'fix', changedFiles: ['src/a.ts'], toolCalls: [] });
    expect(ambiguous.satisfied).toBe(false);
    expect(ambiguous.incomplete).toBe(true);
    const failed = await new IndependentReviewer('reviewer-model', async () => { throw new Error('offline'); }).review({ userRequest: 'fix', changedFiles: [], toolCalls: [] });
    expect(failed.satisfied).toBe(false);
    const missing = await new IndependentReviewer().review({ userRequest: 'fix', changedFiles: ['src/a.ts'], toolCalls: [] });
    expect(missing.satisfied).toBe(false);
  });
});
