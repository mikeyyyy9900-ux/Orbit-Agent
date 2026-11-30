import { Bot, ListTree, MessageCircleQuestion } from 'lucide-react';
import type { Mode } from '@shared/protocol';
import { MODE_HINTS, MODE_LABELS } from '@shared/protocol';
import { cn } from '@/lib/utils';
import { Tooltip } from './ui/tooltip';

const ICONS: Record<Mode, typeof Bot> = {
  ask: MessageCircleQuestion,
  plan: ListTree,
  agent: Bot,
};

export function ModeSwitcher({
  mode,
  onChange,
  disabled,
}: {
  mode: Mode;
  onChange: (mode: Mode) => void;
  disabled?: boolean;
}) {
  return (
    <div
      className="inline-flex items-center gap-0.5 rounded-lg border border-border bg-[color-mix(in_srgb,var(--vscode-foreground)_4%,transparent)] p-0.5"
      role="tablist"
      aria-label="Agent mode"
    >
      {(['ask', 'plan', 'agent'] as Mode[]).map((item) => {
        const Icon = ICONS[item];
        const active = item === mode;
        return (
          <Tooltip key={item} content={MODE_HINTS[item]} side="bottom">
            <button
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => onChange(item)}
              className={cn(
                'inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-[11px] font-medium transition-all disabled:opacity-45',
                active
                  ? 'bg-[color-mix(in_srgb,var(--vscode-foreground)_11%,transparent)] text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className={cn('h-3 w-3', active && item === 'agent' && 'text-[var(--orbit-accent)]')} />
              <span className="orbit-mode-label">{MODE_LABELS[item]}</span>
            </button>
          </Tooltip>
        );
      })}
    </div>
  );
}
