import { useMemo } from 'react';
import { cn } from '@/lib/utils';

type DiffLineKind = 'add' | 'del' | 'hunk' | 'file' | 'context';

function classify(line: string): DiffLineKind {
  if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('Index:')) {
    return 'file';
  }
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'del';
  return 'context';
}

export function DiffView({
  diff,
  className,
  maxHeight = 280,
}: {
  diff: string;
  className?: string;
  maxHeight?: number;
}) {
  const lines = useMemo(() => {
    const raw = diff.split('\n');
    if (raw.length > 0 && raw[raw.length - 1] === '') raw.pop();
    return raw;
  }, [diff]);

  const stats = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const line of lines) {
      const kind = classify(line);
      if (kind === 'add') additions += 1;
      if (kind === 'del') deletions += 1;
    }
    return { additions, deletions };
  }, [lines]);

  if (!diff.trim()) {
    return <div className="py-1 text-[11px] text-muted-foreground">No textual diff.</div>;
  }

  return (
    <div className={cn('overflow-hidden', className)}>
      <div className="flex items-center justify-between px-1 py-0.5 text-[9.5px] text-muted-foreground/70">
        <span className="font-medium uppercase tracking-[0.1em]">Diff</span>
        <span className="font-mono">
          <span className="text-[var(--orbit-success)]">+{stats.additions}</span>{' '}
          <span className="text-[var(--orbit-danger)]">−{stats.deletions}</span>
        </span>
      </div>
      <div className="orbit-diff overflow-auto scrollbar-orbit" style={{ maxHeight }}>
        {lines.map((line, index) => {
          const kind = classify(line);
          return (
            <span
              key={`${index}-${line.slice(0, 24)}`}
              className={cn(
                'orbit-diff-line',
                kind === 'add' && 'orbit-diff-add',
                kind === 'del' && 'orbit-diff-del',
                kind === 'hunk' && 'orbit-diff-hunk',
                kind === 'file' && 'orbit-diff-file',
                kind === 'context' && 'text-foreground/85',
              )}
            >
              {line || ' '}
            </span>
          );
        })}
      </div>
    </div>
  );
}
