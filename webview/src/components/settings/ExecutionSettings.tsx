import type { ExecutionView, SandboxView } from '@shared/protocol';
import { ExecutionDetailsPanel } from '@/components/ChangesAndExecutionPanel';

/** Execution details live in Settings (not on the main agent screen). */
export function ExecutionSettings({
  execution,
  model,
  provider,
  sandbox,
}: {
  execution: ExecutionView | null;
  model?: string;
  provider?: string;
  sandbox?: SandboxView | null;
}) {
  const sandboxCard = sandbox ? <SandboxCard sandbox={sandbox} /> : null;
  if (!execution) {
    return (
      <div className="space-y-3">
        <div className="rounded-xl border border-border bg-card p-3 text-xs text-muted-foreground">
          No execution yet. Start a task to see execution details here.
        </div>
        {sandboxCard}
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
      {sandboxCard}
    </div>
  );
}

function SandboxCard({ sandbox }: { sandbox: SandboxView }) {
  const stateLabel = sandbox.active
    ? 'Isolated'
    : sandbox.mode === 'off'
      ? 'Disabled'
      : sandbox.mode === 'required'
        ? 'Required (unavailable)'
        : 'Fallback';
  return (
    <section className="rounded-xl border border-border bg-card p-3 text-xs">
      <h4 className="text-sm font-semibold">Command sandbox</h4>
      <dl className="mt-2 grid grid-cols-2 gap-1.5 text-muted-foreground">
        <dt>Backend</dt>
        <dd className="text-foreground">{sandbox.label} ({sandbox.backend})</dd>
        <dt>State</dt>
        <dd className={sandbox.active ? 'text-foreground' : 'text-amber-500'}>{stateLabel}</dd>
        <dt>Mode</dt>
        <dd className="text-foreground">{sandbox.mode}</dd>
        <dt>Network</dt>
        <dd className="text-foreground">{sandbox.network}</dd>
        <dt>Workspace</dt>
        <dd className="text-foreground">{sandbox.workspaceWritable ? 'writable' : 'read-only'}</dd>
      </dl>
      {sandbox.reason ? <p className="mt-2 text-muted-foreground">{sandbox.reason}</p> : null}
      {sandbox.warnings.length > 0 ? (
        <ul className="mt-2 list-disc space-y-1 pl-4 text-muted-foreground">
          {sandbox.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      ) : null}
      <p className="mt-2 text-muted-foreground">
        Configure <code>orbit.sandbox.*</code> in VS Code settings. Clean removed workspace ACL grants with
        “Orbit Agent: Clean Sandbox Grants”.
      </p>
    </section>
  );
}
