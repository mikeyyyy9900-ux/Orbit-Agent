import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none tracking-wide transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary/15 text-[var(--orbit-accent)]',
        secondary: 'border-border bg-muted text-muted-foreground',
        outline: 'border-border text-muted-foreground',
        success:
          'border-[color-mix(in_srgb,var(--orbit-success)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-success)_12%,transparent)] text-[var(--orbit-success)]',
        warning:
          'border-[color-mix(in_srgb,var(--orbit-warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-warning)_12%,transparent)] text-[var(--orbit-warning)]',
        danger:
          'border-[color-mix(in_srgb,var(--orbit-danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--orbit-danger)_12%,transparent)] text-[var(--orbit-danger)]',
        violet:
          'border-[color-mix(in_srgb,#a78bfa_35%,transparent)] bg-[color-mix(in_srgb,#a78bfa_12%,transparent)] text-[#c4b5fd]',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
