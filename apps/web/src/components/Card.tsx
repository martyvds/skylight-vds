import type { ReactNode } from 'react';
import { formatAge } from '../lib/cache';
import type { ResourceStatus } from '../lib/useResource';

interface CardProps {
  title: string;
  children: ReactNode;
  className?: string;
  status?: ResourceStatus;
  updatedAt?: number | null;
  action?: ReactNode;
  /** Tighter padding (p-3, header mb-2) for the stacked Home right-column cards. */
  dense?: boolean;
}

export function Card({ title, children, className = '', status, updatedAt, action, dense = false }: CardProps) {
  return (
    <section className={`glass flex min-h-0 flex-col ${dense ? 'px-4 py-3' : 'p-4'} ${className}`}>
      <header className={`${dense ? 'mb-2' : 'mb-3'} flex min-h-[24px] items-center justify-between gap-2`}>
        <h2 className="card-title shrink-0">{title}</h2>
        <div className="flex min-w-0 items-center gap-2">
          {status && <StaleBadge status={status} updatedAt={updatedAt ?? null} />}
          {action}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </section>
  );
}

export function StaleBadge({ status, updatedAt }: { status: ResourceStatus; updatedAt: number | null }) {
  if (status === 'live' || status === 'loading') return null;
  const offline = status === 'offline';
  return (
    <span
      className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${
        offline ? 'bg-amber-400/15 text-amber-200' : 'bg-white/10 text-white/60'
      }`}
      title={updatedAt ? `Last updated ${new Date(updatedAt).toLocaleString()}` : undefined}
    >
      {offline ? 'Offline' : 'Stale'}
      {updatedAt ? ` · ${formatAge(updatedAt)}` : ''}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex flex-1 items-center justify-center text-sm text-white/45">{children}</div>;
}

export function Skeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: lines }, (_, i) => (
        <div key={i} className="h-10 rounded-xl bg-white/5" />
      ))}
    </div>
  );
}
