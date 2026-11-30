/** Failure categories drive bounded recovery. Permissions/denials/destructive ops are never blindly retried. */
export type FailureCategory =
  | 'TRANSIENT'
  | 'RATE_LIMIT'
  | 'NETWORK'
  | 'PERMISSION_DENIED'
  | 'TOOL_ARGUMENT'
  | 'INVALID_FILE_OPERATION'
  | 'COMPILATION'
  | 'TEST_FAILURE'
  | 'MODEL_INVALID_ACTION'
  | 'SANDBOX'
  | 'IRRECOVERABLE'
  | 'UNKNOWN';

const RETRYABLE = new Set<FailureCategory>(['TRANSIENT', 'RATE_LIMIT', 'NETWORK']);

export function classifyFailure(error: unknown): FailureCategory {
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (/workspace-trust|mode-forbidden|terminal-disabled|network-disabled|approval-rejected|permission denied|denied/.test(message)) return 'PERMISSION_DENIED';
  if (/429|rate limit|rate-limited/.test(message)) return 'RATE_LIMIT';
  if (/timeout|timed out|etimedout|econnreset|econnrefused|network|fetch failed/.test(message)) return 'NETWORK';
  if (/malformed arguments|invalid tool|zod|argument/.test(message)) return 'TOOL_ARGUMENT';
  if (/no match|not found|missing-file|patch-ambiguous|file-too-large|binary-file|path-outside-workspace|symlink/.test(message)) return 'INVALID_FILE_OPERATION';
  if (/compile|typescript|tsc|syntax error/.test(message)) return 'COMPILATION';
  if (/test failed|tests failed|assertion/.test(message)) return 'TEST_FAILURE';
  if (/sandbox/.test(message)) return 'SANDBOX';
  if (/cancelled|canceled/.test(message)) return 'IRRECOVERABLE';
  if (/not supported|unknown provider|no such model/.test(message)) return 'IRRECOVERABLE';
  return 'UNKNOWN';
}

export class RecoveryController {
  private attempts = 0;
  private readonly perCategory = new Map<FailureCategory, number>();

  constructor(readonly maxRecoveryAttempts = 3, readonly maxRetries = 2) {}

  canAttempt(category: FailureCategory): boolean {
    if (category === 'PERMISSION_DENIED' || category === 'IRRECOVERABLE') return false;
    if (this.attempts >= this.maxRecoveryAttempts) return false;
    const count = this.perCategory.get(category) ?? 0;
    if (count >= this.maxRetries) return false;
    return RETRYABLE.has(category) || category === 'TOOL_ARGUMENT' || category === 'INVALID_FILE_OPERATION' || category === 'COMPILATION' || category === 'TEST_FAILURE' || category === 'MODEL_INVALID_ACTION' || category === 'SANDBOX' || category === 'UNKNOWN';
  }

  record(category: FailureCategory): number {
    this.attempts += 1;
    const count = (this.perCategory.get(category) ?? 0) + 1;
    this.perCategory.set(category, count);
    return this.attempts;
  }

  get attemptCount(): number { return this.attempts; }
}
