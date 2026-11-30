import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Pause, Play, ShieldQuestion, Square } from 'lucide-react';
import type { AgentStatus } from '@shared/protocol';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';

function useElapsed(startedAt: number | undefined, active: boolean): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  if (!startedAt) return '';
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

export function StatusStrip({
  status,
  running,
  paused,
  onStop,
  onPause,
  onResume,
}: {
  status: AgentStatus;
  running: boolean;
  paused?: boolean;
  onStop: () => void;
  onPause?: () => void;
  onResume?: () => void;
}) {
  const elapsed = useElapsed(status.startedAt, running);
  if (!running && !paused && status.phase !== 'done' && status.phase !== 'error') return null;
  const Icon =
    status.phase === 'error'
      ? AlertCircle
      : status.phase === 'done'
        ? CheckCircle2
        : status.phase === 'awaiting-approval'
          ? ShieldQuestion
          : Loader2;
  return (
    <div className="mx-2 mb-1.5 flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5">
      <Icon
        className={cn(
          'h-3.5 w-3.5 shrink-0',
          status.phase === 'error'
            ? 'text-[var(--orbit-danger)]'
            : status.phase === 'done'
              ? 'text-[var(--orbit-success)]'
              : status.phase === 'awaiting-approval'
                ? 'animate-pulse text-[var(--orbit-warning)]'
                : 'animate-spin text-[var(--orbit-accent)]',
        )}
      />
      <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">
        {status.label}
        {status.detail ? <span className="text-muted-foreground"> · {status.detail}</span> : null}
      </span>
      {elapsed ? <span className="font-mono text-[9.5px] text-muted-foreground">{elapsed}</span> : null}
      {running ? (
        <>
          {onPause ? (
            <Button variant="ghost" size="sm" onClick={onPause} className="h-5 px-1.5 text-[10px] text-muted-foreground">
              <Pause className="h-2.5 w-2.5 fill-current" />
              Pause
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={onStop} className="h-5 px-1.5 text-[10px] text-muted-foreground">
            <Square className="h-2.5 w-2.5 fill-current" />
            Stop
          </Button>
        </>
      ) : null}
      {!running && paused && onResume ? (
        <Button variant="ghost" size="sm" onClick={onResume} className="h-5 px-1.5 text-[10px] text-muted-foreground">
          <Play className="h-2.5 w-2.5 fill-current" />
          Resume
        </Button>
      ) : null}
    </div>
  );
}
