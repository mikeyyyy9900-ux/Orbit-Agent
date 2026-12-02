/** Bounded execution budgets. Runtime enforces; prompts only inform. */
export interface ExecutionBudget {
  maxToolCalls: number;
  maxRetries: number;
  maxRecoveryAttempts: number;
  maxSubagents: number;
  maxDurationMs: number;
  maxCommandDurationMs: number;
  maxModelRequests: number;
}

export function defaultExecutionBudget(maxSteps = 30): ExecutionBudget {
  return {
    maxToolCalls: Math.max(4, maxSteps),
    maxRetries: 2,
    maxRecoveryAttempts: 3,
    maxSubagents: 4,
    maxDurationMs: 15 * 60_000,
    maxCommandDurationMs: 120_000,
    maxModelRequests: Math.max(8, maxSteps + 4),
  };
}

/** Reads the user's VS Code settings; every value is clamped to a safe range. */
export function executionBudgetFromSettings(read: (key: string, fallback: number) => number, maxSteps: number): ExecutionBudget {
  const clamp = (value: number, min: number, max: number, fallback: number) =>
    Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
  const base = defaultExecutionBudget(maxSteps);
  return {
    maxToolCalls: clamp(read('maxToolCalls', base.maxToolCalls), 4, 500, base.maxToolCalls),
    maxRetries: clamp(read('maxRetries', base.maxRetries), 0, 10, base.maxRetries),
    maxRecoveryAttempts: clamp(read('maxRecoveryAttempts', base.maxRecoveryAttempts), 0, 20, base.maxRecoveryAttempts),
    maxSubagents: clamp(read('maxSubagents', base.maxSubagents), 0, 20, base.maxSubagents),
    maxDurationMs: clamp(read('maxExecutionMinutes', base.maxDurationMs / 60_000), 1, 240, base.maxDurationMs / 60_000) * 60_000,
    maxCommandDurationMs: clamp(read('maxCommandSeconds', base.maxCommandDurationMs / 1000), 5, 1800, base.maxCommandDurationMs / 1000) * 1000,
    maxModelRequests: clamp(read('maxModelRequests', base.maxModelRequests), 4, 500, base.maxModelRequests),
  };
}

export class ExecutionBudgetTracker {
  readonly startedAt = Date.now();
  toolCalls = 0;
  modelRequests = 0;
  subagents = 0;
  retries = 0;

  constructor(readonly budget: ExecutionBudget) {}

  recordToolCall(count = 1): void { this.toolCalls += count; }
  recordModelRequest(count = 1): void { this.modelRequests += count; }
  recordSubagent(count = 1): void { this.subagents += count; }
  recordRetry(count = 1): void { this.retries += count; }

  /**
   * Admission check performed BEFORE starting a model request or tool invocation.
   * It never consumes budget: consumption is recorded once when the operation's
   * real result arrives. A rejected invocation is still visible in telemetry via
   * the caller's tool/model event, but it does not silently consume a slot.
   */
  canStart(kind: 'model' | 'tool'): string | undefined {
    const modelRequests = this.modelRequests + (kind === 'model' ? 1 : 0);
    const toolCalls = this.toolCalls + (kind === 'tool' ? 1 : 0);
    if (toolCalls > this.budget.maxToolCalls) return `Maximum tool calls exceeded (${toolCalls}/${this.budget.maxToolCalls}).`;
    if (modelRequests > this.budget.maxModelRequests) return `Maximum model requests exceeded (${modelRequests}/${this.budget.maxModelRequests}).`;
    if (this.subagents > this.budget.maxSubagents) return `Maximum subagent count exceeded (${this.subagents}/${this.budget.maxSubagents}).`;
    if (this.retries > this.budget.maxRetries) return `Maximum retries exceeded (${this.retries}/${this.budget.maxRetries}).`;
    if (Date.now() - this.startedAt > this.budget.maxDurationMs) return `Maximum execution duration exceeded (${this.budget.maxDurationMs}ms).`;
    return undefined;
  }

  get exceededReason(): string | undefined {
    if (this.toolCalls > this.budget.maxToolCalls) return `Maximum tool calls exceeded (${this.toolCalls}/${this.budget.maxToolCalls}).`;
    if (this.modelRequests > this.budget.maxModelRequests) return `Maximum model requests exceeded (${this.modelRequests}/${this.budget.maxModelRequests}).`;
    if (this.subagents > this.budget.maxSubagents) return `Maximum subagent count exceeded (${this.subagents}/${this.budget.maxSubagents}).`;
    if (this.retries > this.budget.maxRetries) return `Maximum retries exceeded (${this.retries}/${this.budget.maxRetries}).`;
    if (Date.now() - this.startedAt > this.budget.maxDurationMs) return `Maximum execution duration exceeded (${this.budget.maxDurationMs}ms).`;
    return undefined;
  }

  assertNotExceeded(): void {
    const reason = this.exceededReason;
    if (reason) throw new Error(reason);
  }
}
