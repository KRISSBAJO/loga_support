import { Lock, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { customerStatuses, type CustomerStatusKey } from '../../content/scenario';
import { cn } from '../../lib/cn';

/** "Verified · captured 14:02": the mark every signed fact carries. */
export function VerifiedTag({ capturedAt, className }: { capturedAt?: string; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 text-[0.68rem] font-medium leading-none text-primary-ink', className)}>
      <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
      <span>
        Verified{capturedAt ? <span className="font-normal text-ink-3"> · captured {capturedAt}</span> : null}
      </span>
    </span>
  );
}

/** The persistent label on private notes. Amber is reserved for this. */
export function TeamOnlyTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded border border-note-line bg-note px-1.5 py-0.5 text-[0.65rem] font-semibold uppercase leading-none tracking-wide text-note-ink',
        className,
      )}
    >
      <Lock className="size-2.5" aria-hidden="true" />
      Team only
    </span>
  );
}

const statusTone: Record<CustomerStatusKey, string> = {
  received: 'border-line-strong bg-subtle text-ink-2',
  working: 'border-transparent bg-primary-soft text-primary-ink',
  needsReply: 'border-ink bg-ink text-bg',
  resolved: 'border-transparent bg-ok-soft text-ok',
};

/** One of the four plain statuses a customer sees. */
export function StatusPill({ status, className }: { status: CustomerStatusKey; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full border px-2 py-1 text-[0.68rem] font-medium leading-none',
        statusTone[status],
        className,
      )}
    >
      {customerStatuses[status]}
    </span>
  );
}

/** Small neutral label, used for release tags and metadata. */
export function Chip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium leading-none text-ink-2',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Avatar({
  initials,
  tone = 'neutral',
  className,
}: {
  initials: string;
  tone?: 'neutral' | 'primary' | 'omo';
  className?: string;
}) {
  const tones = {
    neutral: 'bg-subtle text-ink-2 border-line',
    primary: 'bg-primary-soft text-primary-ink border-transparent',
    omo: 'bg-omo-soft text-omo border-transparent',
  } as const;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex size-6 shrink-0 items-center justify-center rounded-full border text-[0.6rem] font-semibold leading-none',
        tones[tone],
        className,
      )}
    >
      {initials}
    </span>
  );
}
