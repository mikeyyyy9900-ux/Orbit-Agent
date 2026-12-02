import type { ExecutionView } from '@shared/protocol';
import { ExecutionDetailsPanel } from '@/components/ChangesAndExecutionPanel';

/** Execution details live in Settings (not on the main agent screen). */
export function ExecutionSettings({
  execution,
  model,
  provider,
}: {
  execution: ExecutionView | null;
  model?: string;
  provider?: string;
}) {
  if (!execution) {
    return (
      <div className="rounded-xl border border-border bg-card p-3 text-xs text-muted-foreground">
        No execution yet. Start a task to see execution details here.
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <ExecutionDetailsPanel
        record={{
          executionId: execution.executionId,
          conversationId: execution.conversationId,
          state: execution.state,
          modelId: execution.modelId,
          providerId: execution.providerId,
          toolCallCount: execution.toolCallCount,
          recoveryAttempts: execution.recoveryAttempts,
        }}
        model={model ?? execution.modelId ?? 'unknown'}
        provider={provider ?? execution.providerId ?? 'unknown'}
        durationMs={execution.durationMs}
        retryCount={execution.recoveryAttempts}
        verification={
          execution.verification
            ? [
                `${execution.verification.passed} passed`,
                `${execution.verification.failed} failed`,
                `${execution.verification.unverified} unverified`,
              ]
            : undefined
        }
      />
    </div>
  );
}
