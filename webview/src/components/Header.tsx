import {
  Blocks,
  CircleDot,
  FolderGit2,
  History,
  PanelRight,
  Settings2,
  SquarePen,
  WifiOff,
} from 'lucide-react';
import type { AgentStatus, WorkspaceInfo } from '@shared/protocol';
import { cn } from '@/lib/utils';
import { OrbitWordmark } from './orbit/OrbitMark';
import { Tooltip } from './ui/tooltip';
import { Button } from './ui/button';

function StatusDot({ status, running }: { status: AgentStatus; running: boolean }) {
  const color =
    status.phase === 'error'
      ? 'bg-[var(--orbit-danger)]'
      : status.phase === 'awaiting-approval'
        ? 'bg-[var(--orbit-warning)]'
        : status.phase === 'done'
          ? 'bg-[var(--orbit-success)]'
          : running
            ? 'bg-[var(--orbit-accent)]'
            : 'bg-[var(--orbit-success)]';
  return (
    <span className="relative flex h-2 w-2 shrink-0">
      {running ? (
        <span
          className={cn(
            'absolute inline-flex h-full w-full animate-ping rounded-full opacity-40',
            color,
          )}
        />
      ) : null}
      <span className={cn('relative inline-flex h-2 w-2 rounded-full', color)} />
    </span>
  );
}

export function Header({
  workspace,
  status,
  running,
  version,
  onNewChat,
  onHistory,
  onSettings,
  onOpenEditor,
  onExtensions,
}: {
  workspace: WorkspaceInfo | null;
  status: AgentStatus;
  running: boolean;
  version: string;
  onNewChat: () => void;
  onHistory: () => void;
  onSettings: () => void;
  onOpenEditor: () => void;
  onExtensions?: () => void;
}) {
  return (
    <header className="relative z-10 flex h-[52px] shrink-0 items-center gap-2 border-b border-border px-3 orbit-compact">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--orbit-accent)_55%,transparent),color-mix(in_srgb,#a78bfa_45%,transparent),transparent)]" />
      <div className="min-w-0 flex-1">
        <OrbitWordmark />
      </div>

      <div className="orbit-hide-sm flex min-w-0 items-center gap-1.5 rounded-md border border-border px-2 py-1">
        {workspace?.restrictedMode ? (
          <WifiOff className="h-3 w-3 shrink-0 text-[var(--orbit-warning)]" />
        ) : (
          <FolderGit2 className="h-3 w-3 shrink-0 text-muted-foreground" />
        )}
        <span className="max-w-[130px] truncate text-[10.5px] text-muted-foreground">
          {workspace?.name ?? 'No workspace'}
        </span>
        <StatusDot status={status} running={running} />
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <Tooltip content="New conversation">
          <Button variant="ghost" size="iconSm" onClick={onNewChat} aria-label="New conversation">
            <SquarePen className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
        <Tooltip content="History">
          <Button variant="ghost" size="iconSm" onClick={onHistory} aria-label="Conversation history">
            <History className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
        <Tooltip content="Open in editor tab">
          <Button
            variant="ghost"
            size="iconSm"
            onClick={onOpenEditor}
            aria-label="Open in editor tab"
            className="orbit-hide-sm"
          >
            <PanelRight className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
        {onExtensions ? (
          <Tooltip content="Extensions">
            <Button variant="ghost" size="iconSm" onClick={onExtensions} aria-label="Extensions">
              <Blocks className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        ) : null}
        <Tooltip content={`Settings${version ? ` · v${version}` : ''}`}>
          <Button variant="ghost" size="iconSm" onClick={onSettings} aria-label="Settings">
            <Settings2 className="h-3.5 w-3.5" />
          </Button>
        </Tooltip>
      </div>
    </header>
  );
}
