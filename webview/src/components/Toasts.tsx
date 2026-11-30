import { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import type { ToastItem } from '@/state/orbitState';
import { cn } from '@/lib/utils';

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: XCircle,
};

const COLORS = {
  info: 'text-[var(--orbit-accent)]',
  success: 'text-[var(--orbit-success)]',
  warning: 'text-[var(--orbit-warning)]',
  error: 'text-[var(--orbit-danger)]',
};

function Toast({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const Icon = ICONS[toast.level];
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(toast.id), toast.level === 'error' ? 7000 : 4200);
    return () => window.clearTimeout(timer);
  }, [toast.id, toast.level, onDismiss]);

  return (
    <div className="pointer-events-auto flex w-[min(340px,calc(100vw-24px))] items-start gap-2 rounded-xl border border-border bg-popover px-2.5 py-2 shadow-panel animate-fade-up">
      <Icon className={cn('mt-0.5 h-3.5 w-3.5 shrink-0', COLORS[toast.level])} />
      <p className="min-w-0 flex-1 text-[11px] leading-relaxed text-foreground">{toast.message}</p>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        className="grid h-4 w-4 shrink-0 place-items-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
        aria-label="Dismiss notification"
      >
        <X className="h-2.5 w-2.5" />
      </button>
    </div>
  );
}

export function ToastViewport({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-2 z-[90] flex flex-col items-center gap-1.5 px-2">
      {toasts.map((toast) => (
        <Toast key={toast.id} toast={toast} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
