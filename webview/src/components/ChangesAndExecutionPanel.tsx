import { Button } from './ui/button';

export type ExecutionDetailsRecord = {
  executionId: string;
  conversationId: string;
  state: string;
  modelId?: string;
  providerId?: string;
  toolCalls?: unknown[];
  toolCallCount?: number;
  recoveryAttempts: number;
};

export interface ChangeItem { path: string; kind: 'created' | 'modified' | 'deleted'; addedLines?: number; removedLines?: number; diff?: string; verificationStatus?: 'unverified' | 'passed' | 'failed'; agentOwned?: boolean; }

/** Changes panel: created/modified/deleted, diffs, counts, verification, revert controls. */
export function ChangesPanel({ changes, onRevert, onInspectDiff }: { changes: ChangeItem[]; onRevert?: (path: string) => void; onInspectDiff?: (path: string) => void }) {
  const totalAdded = changes.reduce((sum, change) => sum + (change.addedLines ?? 0), 0);
  const totalRemoved = changes.reduce((sum, change) => sum + (change.removedLines ?? 0), 0);
  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2 text-xs">
      <header className="mb-2 flex items-center justify-between"><span className="font-medium">Changes</span><span className="font-mono text-muted-foreground">+{totalAdded} −{totalRemoved}</span></header>
      <ul className="space-y-1">
        {changes.map((change) => (
          <li key={`${change.kind}:${change.path}`} className="flex items-center gap-2">
            <span className={change.kind === 'deleted' ? 'text-[var(--orbit-danger)]' : change.kind === 'created' ? 'text-[var(--orbit-success)]' : 'text-muted-foreground'}>{change.kind}</span>
            <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onInspectDiff?.(change.path)}>{change.path}</button>
            <span className="font-mono text-muted-foreground">+{change.addedLines ?? 0} -{change.removedLines ?? 0}</span>
            {change.agentOwned && onRevert ? <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => onRevert(change.path)}>Revert</Button> : null}
          </li>
        ))}
      </ul>
      {changes.length === 0 ? <div className="text-muted-foreground">No changes.</div> : null}
    </section>
  );
}

/** Optional advanced execution details. Shows only trustworthy metrics. */
export function ExecutionDetailsPanel({ record, model, provider, contextUsed, tokenUsage, durationMs, retryCount, recovery, subagentActivity, verification }: { record: ExecutionDetailsRecord; model?: string; provider?: string; contextUsed?: number; tokenUsage?: { input?: number; output?: number; total?: number; estimated?: boolean }; durationMs?: number; retryCount?: number; recovery?: string[]; subagentActivity?: string[]; verification?: string[] }) {
  return (
    <section className="rounded-lg border border-border bg-card px-3 py-2 text-xs">
      <header className="mb-2 font-medium">Execution details</header>
      <dl className="grid grid-cols-2 gap-1 text-muted-foreground">
        <dt>Model</dt><dd>{model ?? record.modelId ?? 'unknown'}</dd>
        <dt>Provider</dt><dd>{provider ?? record.providerId ?? 'unknown'}</dd>
        <dt>State</dt><dd>{record.state}</dd>
        <dt>Tool calls</dt><dd>{record.toolCallCount ?? record.toolCalls?.length ?? 0}</dd>
        <dt>Context</dt><dd>{contextUsed === undefined ? 'unknown' : contextUsed}</dd>
        <dt>Tokens</dt><dd>{tokenUsage?.estimated ? '~' : ''}{tokenUsage?.total ?? 'unknown'}</dd>
        <dt>Duration</dt><dd>{durationMs === undefined ? 'unknown' : `${durationMs}ms`}</dd>
        <dt>Retries</dt><dd>{retryCount ?? record.recoveryAttempts}</dd>
      </dl>
      {recovery?.length ? <div className="mt-2"><div className="font-medium">Recovery</div>{recovery.map((item) => <div key={item}>{item}</div>)}</div> : null}
      {subagentActivity?.length ? <div className="mt-2"><div className="font-medium">Subagents</div>{subagentActivity.map((item) => <div key={item}>{item}</div>)}</div> : null}
      {verification?.length ? <div className="mt-2"><div className="font-medium">Verification</div>{verification.map((item) => <div key={item}>{item}</div>)}</div> : null}
    </section>
  );
}
