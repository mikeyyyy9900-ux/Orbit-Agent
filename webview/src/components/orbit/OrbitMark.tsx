import { useId } from 'react';
import { cn } from '@/lib/utils';

export function OrbitMark({
  size = 26,
  className,
  animated = true,
}: {
  size?: number;
  className?: string;
  animated?: boolean;
}) {
  const id = useId().replace(/:/g, '');
  const ring = `ring-${id}`;
  const core = `core-${id}`;
  const satellite = `sat-${id}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      fill="none"
      className={cn('shrink-0 overflow-visible', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={ring} x1="5" y1="8" x2="43" y2="41" gradientUnits="userSpaceOnUse">
          <stop stopColor="#67e8f9" />
          <stop offset="0.5" stopColor="#22d3ee" />
          <stop offset="1" stopColor="#a78bfa" />
        </linearGradient>
        <radialGradient id={core} cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(24 24) rotate(90) scale(9)">
          <stop stopColor="#f0fdff" />
          <stop offset="0.55" stopColor="#a5f3fc" />
          <stop offset="1" stopColor="#22d3ee" stopOpacity="0.25" />
        </radialGradient>
        <filter id={satellite} x="-4" y="-4" width="56" height="56" filterUnits="userSpaceOnUse">
          <feGaussianBlur stdDeviation="1.8" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <circle cx="24" cy="24" r="7.4" fill={`url(#${core})`} opacity="0.28" />
      <ellipse
        cx="24"
        cy="24"
        rx="19"
        ry="9.4"
        transform="rotate(-28 24 24)"
        stroke={`url(#${ring})`}
        strokeWidth="1.7"
        opacity="0.95"
      />
      <ellipse
        cx="24"
        cy="24"
        rx="13.6"
        ry="6.2"
        transform="rotate(32 24 24)"
        stroke={`url(#${ring})`}
        strokeWidth="1"
        opacity="0.5"
        className={animated ? 'orbit-trace' : undefined}
      />
      <circle cx="24" cy="24" r="3.3" fill={`url(#${core})`} />
      <circle cx="24" cy="24" r="1.35" fill="#ecfeff" />
      <g filter={`url(#${satellite})`}>
        <circle cx="40.2" cy="14.1" r="2.5" fill="#a78bfa" />
        <circle cx="40.2" cy="14.1" r="1.05" fill="#f5f3ff" />
      </g>
      {animated ? (
        <circle r="1.35" fill="#67e8f9" opacity="0.9">
          <animateMotion
            dur="7s"
            repeatCount="indefinite"
            path="M24,14.6 A9.4,9.4 0 0 1 24,33.4 A9.4,9.4 0 0 1 24,14.6"
            rotate="auto"
          />
        </circle>
      ) : null}
    </svg>
  );
}

export function OrbitWordmark({ className }: { className?: string }) {
  return (
    <div className={cn('flex min-w-0 items-center gap-2', className)}>
      <OrbitMark size={25} />
      <div className="flex min-w-0 flex-col leading-none">
        <span className="truncate text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">
          Orbit <span className="font-normal text-muted-foreground">Agent</span>
        </span>
        <span className="mt-0.5 text-[9px] uppercase tracking-[0.16em] text-muted-foreground/80">
          Bring your own model
        </span>
      </div>
    </div>
  );
}
