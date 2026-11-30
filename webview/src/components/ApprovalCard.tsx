import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  FilePenLine,
  ShieldAlert,
  Terminal,
  X,
} from 'lucide-react';
import type { ApprovalRequest } from '@shared/protocol';
import { cn } from '@/lib/utils';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { DiffView } from './DiffView';

const RISK_LABELS: Record<string, string> = {
  safe: 'Low risk',
  network: 'Network access',
  install: 'Installs software',
  destructive: 'Destructive',
  'git-history': 'History-changing',
  credentials: 'Credential access',
};

export function ApprovalCard({
  request,
  onResolve,
  busy,
}: {
  request: ApprovalRequest;
  onResolve: (approved: boolean) => void;
  busy?: boolean;
}) {
  const [showDiff, setShowDiff] = useState(true);
  const isCommand = request.kind === 'command';
  const risk = request.risk ?? 'safe';
  const highRisk = risk === 'destructive' || risk === 'credentials' || risk === 'git-history';

  return (
    <div className="mx-2 mb-2 overflow-hidden rounded-xl border border-[color-mix(in_srgb,var(--orbit-warning)_45%,transparent)] bg-[color-mix(in_srgb,var(--orbit-warning)_6%,var(--orbit-card))] shadow-panel animate-fade-up">
      <div className="flex items-start gap-2.5 px-3 py-2.5">
        <span
          className={cn(
            'mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-lg',
            highRisk
              ? 'bg-[color-mix(in_srgb,var(--orbit-danger)_15%,transparent)] text-[var(--orbit-danger)]'
              : 'bg-[color-mix(in_srgb,var(--orbit-warning)_15%,transparent)] text-[var(--orbit-warning)]',
          )}
        >
          {isCommand ? <Terminal className="h-4 w-4" /> : <FilePenLine className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3 className="text-[12.5px] font-semibold text-foreground">{request.title}</h3>
            {isCommand ? (
              <Badge variant={highRisk ? 'danger' : 'warning'}>
                {highRisk ? <AlertTriangle className="h-2.5 w-2.5" /> : <ShieldAlert className="h-2.5 w-2.5" />}
                {RISK_LABELS[risk] ?? risk}
              </Badge>
            ) : (
              <Badge variant="warning">File change</Badge>
            )}
          </div>
          <p className="mt-1 text-[11.5px] leading-relaxed text-muted-foreground">{request.description}</p>
          {request.reason ? (
            <p className="mt-1 text-[11px] leading-relaxed text-foreground/75">
              <span className="text-muted-foreground">Reason: </span>
              {request.reason}
            </p>
          ) : null}
          {isCommand && request.command ? (
            <div className="mt-2 overflow-hidden rounded-lg border border-border bg-[var(--orbit-code-bg)]">
              <code className="block overflow-x-auto scrollbar-orbit px-2.5 py-2 font-mono text-[11px] text-foreground">
                <span className="text-[var(--orbit-accent)]">$ </span>
                {request.command} {(request.args ?? []).join(' ')}
              </code>
              {request.cwd ? (
                <div className="border-t border-border/70 px-2.5 py-1 font-mono text-[10px] text-muted-foreground">
                  cwd: {request.cwd}
                </div>
              ) : null}
            </div>
          ) : null}
          {request.diff ? (
            <div className="mt-2">
              <button
                type="button"
                onClick={() => setShowDiff((value) => !value)}
                className="mb-1 inline-flex items-center gap-1 text-[10.5px] text-muted-foreground hover:text-foreground"
              >
                <ChevronDown className={cn('h-3 w-3 transition-transform', !showDiff && '-rotate-90')} />
                {showDiff ? 'Hide diff' : 'Show diff'}
              </button>
              {showDiff ? <DiffView diff={request.diff} maxHeight={240} /> : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 bg-[color-mix(in_srgb,var(--vscode-foreground)_2%,transparent)] px-3 py-2">
        <span className="mr-auto hidden text-[10px] text-muted-foreground sm:block">
          {isCommand ? 'The command runs in your workspace.' : 'The file is written only after approval.'}
        </span>
        <Button variant="ghost" size="sm" onClick={() => onResolve(false)} disabled={busy}>
          <X className="h-3.5 w-3.5" />
          Reject
        </Button>
        <Button variant="accent" size="sm" onClick={() => onResolve(true)} loading={busy}>
          <Check className="h-3.5 w-3.5" />
          Approve
        </Button>
      </div>
    </div>
  );
}
