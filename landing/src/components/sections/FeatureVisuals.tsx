import {
  Check,
  EyeOff,
  LoaderCircle,
  Lock,
  LockOpen,
  Mail,
  SendHorizontal,
  ShieldCheck,
  UserX,
  X,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { customerStatuses, scenario, type CustomerStatusKey } from '../../content/scenario';
import { features, type FeatureKey } from '../../content/site';
import { useLoopPhase } from '../../hooks/useLoopPhase';
import { cn } from '../../lib/cn';
import { Avatar, StatusPill, TeamOnlyTag } from '../ui/Tags';

/**
 * The product drawings inside the feature cards. Each one plays a short loop while its card
 * is on screen (`active`) and rests on a complete, readable state under reduced motion.
 * They are decorative: the card's heading and sentence carry the meaning.
 */
export function FeatureVisual({ kind, active }: { kind: FeatureKey; active: boolean }) {
  switch (kind) {
    case 'inbox':
      return <InboxVisual active={active} />;
    case 'modes':
      return <ModesVisual active={active} />;
    case 'delivery':
      return <DeliveryVisual active={active} />;
    case 'statuses':
      return <StatusesVisual active={active} />;
    case 'isolation':
      return <IsolationVisual active={active} />;
    case 'redaction':
      return <RedactionVisual active={active} />;
  }
}

/* ------------------------------------------------------------------ inbox */

const OWNERS = ['Unassigned', scenario.agent.firstName, 'Amaka'] as const;
const STATUSES = ['Open', 'Resolved', 'Closed'] as const;
const NEXT = ['Team', 'Customer', 'Third party'] as const;

const INBOX_PHASES = [
  { owner: 0, status: 0, next: 0 },
  { owner: 1, status: 0, next: 0 },
  { owner: 1, status: 0, next: 1 },
  { owner: 1, status: 0, next: 2 },
  { owner: 1, status: 1, next: 2 },
] as const;
const INBOX_DURATIONS = [1800, 2200, 2400, 2800, 2600] as const;

function Rail({ label, options, index, muted = false }: { label: string; options: readonly string[]; index: number; muted?: boolean }) {
  return (
    <div className="grid items-center gap-1.5 sm:grid-cols-[6.5rem_minmax(0,1fr)] sm:gap-3">
      <span className="text-[0.8125rem] font-medium text-ink-2">{label}</span>
      <div
        className={cn(
          'relative grid grid-cols-3 rounded-lg border border-line bg-subtle p-1 transition-opacity duration-500',
          muted && 'opacity-45',
        )}
      >
        <span
          className="absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-md border border-line-strong bg-surface shadow-card transition-transform duration-500 ease-[cubic-bezier(0.2,0.7,0.2,1)]"
          style={{ transform: `translateX(${index * 100}%)` }}
        />
        {options.map((option, optionIndex) => (
          <span
            key={option}
            className={cn(
              'relative z-10 truncate px-1 py-1.5 text-center text-[0.8125rem] transition-colors duration-300',
              optionIndex === index ? 'font-semibold text-ink' : 'text-ink-3',
            )}
          >
            {option}
          </span>
        ))}
      </div>
    </div>
  );
}

function InboxVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(INBOX_DURATIONS, active, 3);
  const state = INBOX_PHASES[phase] ?? INBOX_PHASES[0];

  return (
    <div className="w-full">
      <div className="flex items-center gap-3 rounded-xl border border-line px-4 py-3">
        <Avatar initials={scenario.customer.initials} className="size-9 text-xs" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-ink">{scenario.subject}</p>
          <p className="truncate text-[0.8125rem] text-ink-3">
            {scenario.customer.name} · {scenario.ticketReference}
          </p>
        </div>
        <span className="hidden shrink-0 items-center gap-1 rounded-full bg-primary-soft px-2.5 py-1 text-xs font-medium text-primary-ink sm:inline-flex">
          <ShieldCheck className="size-3.5" />3 verified facts
        </span>
      </div>

      <div className="mt-4 space-y-2.5">
        <Rail label="Owner" options={OWNERS} index={state.owner} />
        <Rail label="Status" options={STATUSES} index={state.status} />
        <Rail label="Next action" options={NEXT} index={state.next} muted={state.status !== 0} />
      </div>

      <p key={phase} className="mt-4 flex min-h-5 animate-fade items-center gap-2 text-[0.8125rem] text-ink-2">
        <span className="size-1.5 shrink-0 rounded-full bg-primary" />
        {features.inboxCaptions[phase]}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ modes */

const MODES_DURATIONS = [2800, 550, 3000] as const;

function ModesVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(MODES_DURATIONS, active, 2);
  const note = phase > 0;
  const locked = phase === 2;

  return (
    <div
      className={cn(
        'w-full rounded-xl border p-3 transition-colors duration-500',
        note ? 'border-note-line bg-note' : 'border-line bg-surface',
      )}
    >
      <div className="relative grid grid-cols-2 rounded-lg border border-line bg-subtle p-1 text-[0.8125rem]">
        <span
          className="absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/2)] rounded-md border border-line-strong bg-surface shadow-card transition-transform duration-500 ease-[cubic-bezier(0.2,0.7,0.2,1)]"
          style={{ transform: `translateX(${note ? 100 : 0}%)` }}
        />
        <span className={cn('relative z-10 py-1.5 text-center', !note ? 'font-semibold text-ink' : 'text-ink-3')}>
          Reply to customer
        </span>
        <span className={cn('relative z-10 py-1.5 text-center', note ? 'font-semibold text-ink' : 'text-ink-3')}>
          Internal note
        </span>
      </div>

      <p key={note ? 'note' : 'reply'} className="mt-3 min-h-[4.5rem] animate-fade text-sm leading-relaxed text-ink">
        {note
          ? 'Payment is confirmed, so this is ticket delivery, not billing.'
          : `Hi ${scenario.customer.firstName}, your payment went through. I have sent both tickets again.`}
      </p>

      <div className="mt-3 flex items-center justify-between gap-3">
        <span className={cn('flex min-w-0 items-center gap-1.5 text-[0.8125rem]', note ? 'text-note-ink' : 'text-ink-3')}>
          {note ? (
            locked ? (
              <Lock key="locked" className="size-4 shrink-0 animate-rise" />
            ) : (
              <LockOpen className="size-4 shrink-0" />
            )
          ) : null}
          <span className="truncate">
            {note ? `${scenario.customer.firstName} will not see this` : `Visible to ${scenario.customer.name}`}
          </span>
        </span>
        {note ? (
          <TeamOnlyTag className={cn('px-2 py-1 text-[0.7rem] transition-opacity duration-300', locked ? 'opacity-100' : 'opacity-0')} />
        ) : (
          <span className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-[0.8125rem] font-semibold text-on-primary">
            Send reply <SendHorizontal className="size-3.5" />
          </span>
        )}
      </div>
    </div>
  );
}

/* --------------------------------------------------------------- delivery */

const DELIVERY_DURATIONS = [1500, 1900, 1500, 3200] as const;

function StepRow({ icon, tone, children, dim = false }: { icon: ReactNode; tone: 'ok' | 'danger' | 'neutral'; children: ReactNode; dim?: boolean }) {
  const tones = {
    ok: 'bg-ok-soft text-ok',
    danger: 'bg-danger-soft text-danger',
    neutral: 'bg-subtle text-ink-3',
  } as const;
  return (
    <li className={cn('flex items-center gap-3 transition-opacity duration-500', dim && 'opacity-35')}>
      <span className={cn('flex size-7 shrink-0 items-center justify-center rounded-full transition-colors duration-300', tones[tone])}>
        {icon}
      </span>
      <span className={cn('text-sm', tone === 'danger' ? 'font-medium text-danger' : 'text-ink')}>{children}</span>
    </li>
  );
}

function DeliveryVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(DELIVERY_DURATIONS, active, 3);

  return (
    <div className="w-full">
      <ol className="space-y-3">
        <StepRow icon={<Check className="size-4" />} tone="ok">
          Reply saved with its email
        </StepRow>
        <StepRow
          icon={phase === 0 ? <Mail className="size-3.5" /> : <X className="size-4" />}
          tone={phase === 0 ? 'neutral' : 'danger'}
        >
          {phase === 0 ? 'Sending email' : 'Email delivery delayed'}
        </StepRow>
        <StepRow
          dim={phase < 2}
          icon={phase === 3 ? <Check className="size-4" /> : <LoaderCircle className={cn('size-4', phase === 2 && 'animate-spin')} />}
          tone={phase === 3 ? 'ok' : 'neutral'}
        >
          {phase === 3 ? 'Delivered on retry' : 'Retrying'}
        </StepRow>
      </ol>
      <p className="mt-5 flex items-center justify-between border-t border-line pt-4 text-[0.8125rem] text-ink-2">
        Messages in the conversation
        <span className="font-mono text-sm font-semibold text-ink">1</span>
      </p>
    </div>
  );
}

/* --------------------------------------------------------------- statuses */

const STATUS_ORDER: readonly CustomerStatusKey[] = ['received', 'working', 'needsReply', 'resolved'];
const STATUS_HINTS: Record<CustomerStatusKey, string> = {
  received: 'We will email you when the team replies.',
  working: `${scenario.agent.firstName} is looking into it.`,
  needsReply: `${scenario.agent.firstName} asked you a question.`,
  resolved: 'You can reopen this if it comes back.',
};
const STATUS_DURATIONS = [2000, 2000, 2000, 2000] as const;

function StatusesVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(STATUS_DURATIONS, active, 2);
  const status = STATUS_ORDER[phase] ?? 'received';

  return (
    <div className="w-full">
      <p className="flex items-center gap-2 text-[0.8125rem] font-semibold text-ink">
        <span className="size-2.5 rounded-sm bg-omo" />
        {scenario.company} Help
        <span className="font-normal text-ink-3">· My requests</span>
      </p>
      <div className="mt-3 rounded-xl border border-line p-4">
        <p className="truncate text-sm font-semibold text-ink">{scenario.subject}</p>
        <div className="mt-3 flex min-h-7 items-center">
          <StatusPill key={status} status={status} className="animate-rise px-2.5 py-1.5 text-xs" />
        </div>
        <p key={`${status}-hint`} className="mt-2 animate-fade text-[0.8125rem] text-ink-3">
          {STATUS_HINTS[status]}
        </p>
        <div className="mt-4 grid grid-cols-4 gap-1.5" aria-hidden="true">
          {STATUS_ORDER.map((item, index) => (
            <span
              key={item}
              title={customerStatuses[item]}
              className={cn('h-1 rounded-full transition-colors duration-500', index <= phase ? 'bg-primary' : 'bg-line')}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- isolation */

const ISOLATION_DURATIONS = [900, 1300, 3000] as const;

function Vault({ name, align }: { name: string; align: 'left' | 'right' }) {
  return (
    <div className={cn('rounded-xl border border-line p-3', align === 'right' && 'text-right')}>
      <p className="text-[0.8125rem] font-semibold text-ink">{name}</p>
      <p className="mt-1 text-xs leading-relaxed text-ink-3">Tickets and contacts</p>
    </div>
  );
}

function IsolationVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(ISOLATION_DURATIONS, active, 2);
  const blocked = phase === 2;

  return (
    <div className="w-full">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-stretch gap-3">
        <Vault name="Workspace A" align="left" />
        <div className="flex flex-col items-center gap-1.5">
          <span className="w-px flex-1 bg-line-strong" />
          <span
            className={cn(
              'flex size-8 items-center justify-center rounded-full border transition-colors duration-300',
              blocked ? 'border-primary bg-primary text-on-primary' : 'border-line-strong bg-surface text-ink-2',
            )}
          >
            <Lock className="size-4" />
          </span>
          <span className="w-px flex-1 bg-line-strong" />
        </div>
        <Vault name="Workspace B" align="right" />
      </div>

      {/* A request from B travels toward A and stops at the wall. */}
      <div className="relative mt-4 h-6">
        <span className="absolute inset-x-0 top-1/2 h-px bg-line" />
        <span className="absolute left-1/2 top-1/2 h-3 w-px -translate-y-1/2 bg-line-strong" />
        <span
          className={cn(
            'absolute top-1/2 size-2.5 -translate-y-1/2 rounded-full bg-ink transition-[left,opacity] ease-[cubic-bezier(0.3,0.6,0.3,1)]',
            phase === 0 ? 'duration-0' : 'duration-1000',
          )}
          style={{ left: phase === 0 ? 'calc(100% - 0.75rem)' : 'calc(50% + 0.5rem)', opacity: blocked ? 0.35 : 1 }}
        />
      </div>

      <p className="mt-3 flex min-h-6 items-center justify-between gap-2 text-[0.8125rem] text-ink-2">
        <span>B tries to read A’s ticket</span>
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full bg-primary-soft px-2 py-1 text-xs font-medium text-primary-ink transition-opacity duration-300',
            blocked ? 'opacity-100' : 'opacity-0',
          )}
        >
          <ShieldCheck className="size-3.5" />
          Blocked · 0 rows
        </span>
      </p>
    </div>
  );
}

/* -------------------------------------------------------------- redaction */

const REDACTION_DURATIONS = [1500, 900, 2200, 3200] as const;

function RedactionVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(REDACTION_DURATIONS, active, 3);
  const wiped = phase >= 1;
  const erased = phase === 3;

  return (
    <div className="grid w-full gap-3 sm:grid-cols-2">
      <div className="rounded-xl border border-line p-4">
        <p className="text-[0.8125rem] text-ink-3">{scenario.customer.name} · customer statement</p>
        <p className="mt-2 text-sm leading-relaxed text-ink">
          My card number is{' '}
          <span className="relative inline-block whitespace-nowrap align-baseline font-mono">
            <span className={cn('transition-opacity duration-300', phase >= 2 && 'opacity-0')}>4000 1234 5678 9010</span>
            <span
              className="absolute -inset-x-1 inset-y-0 origin-left rounded-sm bg-ink transition-transform duration-700 ease-[cubic-bezier(0.3,0.6,0.3,1)]"
              style={{ transform: `scaleX(${wiped ? 1 : 0})` }}
            />
          </span>
        </p>
        <p
          className={cn(
            'mt-3 flex items-center gap-1.5 text-[0.8125rem] text-ink-2 transition-opacity duration-500',
            phase >= 2 ? 'opacity-100' : 'opacity-0',
          )}
        >
          <EyeOff className="size-3.5 shrink-0" />
          Redacted by {scenario.agent.firstName}. Original purged.
        </p>
      </div>

      <div className="flex flex-col justify-between rounded-xl border border-line p-4">
        <div className="flex items-center gap-3">
          <span
            className={cn(
              'flex size-9 shrink-0 items-center justify-center rounded-full border text-xs font-semibold transition-colors duration-500',
              erased ? 'border-dashed border-line-strong text-ink-3' : 'border-line bg-subtle text-ink-2',
            )}
          >
            {erased ? <UserX className="size-4" /> : scenario.customer.initials}
          </span>
          <div key={erased ? 'erased' : 'contact'} className="min-w-0 animate-fade">
            <p className="truncate text-sm font-semibold text-ink">{erased ? 'Erased contact' : scenario.customer.name}</p>
            <p className="truncate text-[0.8125rem] text-ink-3">
              {erased ? 'Identity and messages removed' : scenario.customer.email}
            </p>
          </div>
        </div>
        <p className="mt-3 text-[0.8125rem] text-ink-2">
          {erased ? 'The ticket count stays correct. The action is audited.' : 'An administrator can erase a contact.'}
        </p>
      </div>
    </div>
  );
}
