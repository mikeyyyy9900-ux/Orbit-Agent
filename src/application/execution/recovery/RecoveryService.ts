import type { FailureCategory } from '../recoveryController';

export type RecoveryAction =
  | 'REPLAN'
  | 'REREAD_FILE'
  | 'INSPECT_ERROR'
  | 'CHANGE_IMPLEMENTATION_STRATEGY'
  | 'RUN_TARGETED_DIAGNOSTIC'
  | 'REDUCE_SCOPE'
  | 'REQUEST_USER_INPUT'
  | 'STOP';

export interface RecoveryContext {
  category: FailureCategory;
  attemptedOperation: string;
  fingerprint: string;
  reason: string;
  actualError?: string;
  attempt: number;
  maxAttempts: number;
  remainingModelRequests?: number;
  remainingToolCalls?: number;
}

/** Never retry denials, cancellations, or irreversible operations. */
export function selectRecoveryAction(ctx: RecoveryContext): RecoveryAction {
  if (ctx.category === 'PERMISSION_DENIED' || ctx.category === 'IRRECOVERABLE') return 'STOP';
  if (ctx.attempt >= ctx.maxAttempts) return 'REQUEST_USER_INPUT';
  if ((ctx.remainingToolCalls ?? Infinity) <= 1 || (ctx.remainingModelRequests ?? Infinity) <= 1) return 'REDUCE_SCOPE';
  if (ctx.category === 'INVALID_FILE_OPERATION') return 'REREAD_FILE';
  if (ctx.category === 'TEST_FAILURE' || ctx.category === 'COMPILATION') return 'RUN_TARGETED_DIAGNOSTIC';
  if (ctx.category === 'TOOL_ARGUMENT') return 'CHANGE_IMPLEMENTATION_STRATEGY';
  if (ctx.category === 'NETWORK' || ctx.category === 'RATE_LIMIT' || ctx.category === 'TRANSIENT') return 'INSPECT_ERROR';
  if (ctx.category === 'MODEL_INVALID_ACTION') return 'REPLAN';
  return 'REPLAN';
}

/** Host-authored directive; the model cannot generate or alter it. */
export function buildRecoveryMessage(ctx: RecoveryContext, action = selectRecoveryAction(ctx)): string {
  const lines = [
    `Recovery action: ${action}.`,
    `Previous attempted operation: ${ctx.attemptedOperation} (fingerprint ${ctx.fingerprint}).`,
    `Why it failed: ${ctx.reason}`,
    `Actual error/evidence: ${(ctx.actualError ?? 'none recorded').slice(0, 600)}`,
    'Do not repeat the same operation with unchanged arguments.',
    `Required inspection: ${action === 'REREAD_FILE' ? 'Re-read the affected file and its current contents before editing.' : action === 'RUN_TARGETED_DIAGNOSTIC' ? 'Run a targeted diagnostic and read its full failure output.' : 'Inspect the latest tool result and current workspace state.'}`,
    `Proposed alternative: ${action}. Choose a materially different implementation or command.`,
    `Recovery attempt ${ctx.attempt}/${ctx.maxAttempts}.`,
    `Remaining budget: ${ctx.remainingModelRequests ?? 'unknown'} model requests, ${ctx.remainingToolCalls ?? 'unknown'} tool calls.`,
  ];
  if (action === 'STOP' || action === 'REQUEST_USER_INPUT') lines.push('Stop making changes and explain the blocker to the user.');
  return lines.join('\n');
}

/** Exponential backoff with jitter, for transient provider/network failures only. */
export function transientBackoffMs(attempt: number, random: () => number = Math.random): number {
  const bounded = Math.max(0, Math.min(8, attempt));
  const base = Math.min(10_000, 250 * 2 ** bounded);
  return Math.round(base * (0.5 + random() * 0.5));
}
