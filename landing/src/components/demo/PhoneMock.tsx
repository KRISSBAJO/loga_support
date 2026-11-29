import { ChevronLeft, CircleCheck, LifeBuoy, Mail, SendHorizontal, ShieldCheck, Ticket } from 'lucide-react';
import type { ReactNode } from 'react';
import { contextFields, scenario } from '../../content/scenario';
import { cn } from '../../lib/cn';
import { StatusPill } from '../ui/Tags';
import type { PhoneView } from './demoState';
import { Typed } from './Typed';

const bookingReference = contextFields.find((field) => field.key === 'booking_reference')?.value ?? '';

/** The customer's phone: the example company's app, then its hosted help center. */
export function PhoneMock({ view }: { view: PhoneView }) {
  return (
    <div className="relative mx-auto h-[30rem] w-[15.5rem] shrink-0 rounded-[2.1rem] border-[6px] border-ink bg-surface shadow-card dark:border-line-strong">
      <div className="absolute left-1/2 top-1.5 z-20 h-3.5 w-16 -translate-x-1/2 rounded-full bg-ink dark:bg-line-strong" />
      <div className="relative flex h-full flex-col overflow-hidden rounded-[1.7rem]">
        <div className="flex h-7 shrink-0 items-end justify-between px-5 pb-0.5 text-[0.6rem] font-semibold text-ink">
          <span>{scenario.capturedAt}</span>
          <span className="flex items-center gap-0.5" aria-hidden="true">
            <span className="h-1 w-0.5 rounded-sm bg-ink" />
            <span className="h-1.5 w-0.5 rounded-sm bg-ink" />
            <span className="h-2 w-0.5 rounded-sm bg-ink" />
            <span className="ml-1 h-2 w-4 rounded-[3px] border border-ink">
              <span className="block h-full w-3/4 bg-ink" />
            </span>
          </span>
        </div>

        {view.screen === 'booking' ? <BookingScreen tapping={view.tapping} /> : null}
        {view.screen === 'form' ? <FormScreen view={view} /> : null}
        {view.screen === 'received' ? <ReceivedScreen /> : null}
        {view.screen === 'request' ? <RequestScreen view={view} /> : null}

        {view.notification ? (
          <div className="absolute inset-x-2 top-8 z-10 flex animate-drop items-start gap-2 rounded-xl border border-line bg-surface p-2.5 shadow-lift">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-omo text-on-omo">
              <Mail className="size-3.5" />
            </span>
            <span className="min-w-0 text-[0.65rem] leading-snug">
              <span className="block font-semibold text-ink">{scenario.company} Support replied</span>
              <span className="block truncate text-ink-3">Open your request {scenario.ticketReference}</span>
            </span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function AppBar({ title, back }: { title: string; back?: string }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-line px-3">
      {back ? <ChevronLeft className="-ml-1 size-4 text-ink-3" /> : null}
      <span className="flex size-4 items-center justify-center rounded bg-omo text-on-omo">
        <Ticket className="size-2.5" />
      </span>
      <span className="text-[0.72rem] font-semibold text-ink">{title}</span>
      {back ? <span className="ml-auto truncate text-[0.6rem] text-ink-3">{back}</span> : null}
    </div>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 animate-fade flex-col">{children}</div>;
}

function BookingScreen({ tapping }: { tapping: boolean }) {
  return (
    <Screen>
      <AppBar title={scenario.company} back="My bookings" />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
        <div className="overflow-hidden rounded-xl border border-line">
          <div className="relative h-20 bg-omo">
            <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_120%,rgb(255_255_255/0.35),transparent_55%),radial-gradient(circle_at_85%_-10%,rgb(255_255_255/0.25),transparent_50%)]" />
            <span className="absolute bottom-2 left-3 text-[0.6rem] font-semibold uppercase tracking-widest text-on-omo">
              Live music
            </span>
          </div>
          <div className="space-y-1 p-3">
            <p className="text-sm font-semibold leading-tight text-ink">{scenario.event.name}</p>
            <p className="text-[0.68rem] text-ink-2">{scenario.event.when}</p>
            <p className="text-[0.68rem] text-ink-2">{scenario.event.venue}</p>
          </div>
        </div>

        <dl className="divide-y divide-line rounded-xl border border-line text-[0.68rem]">
          <Row label="Booking" value={bookingReference} mono />
          <Row label="Seats" value={scenario.event.seats} />
          <Row label="Payment" value="Paid" />
        </dl>

        <div className="mt-auto space-y-2">
          <div className="flex h-9 items-center justify-center rounded-lg border border-line text-[0.72rem] font-medium text-ink-2">
            View tickets
          </div>
          <div
            className={cn(
              'relative flex h-9 items-center justify-center gap-1.5 rounded-lg bg-omo text-[0.72rem] font-semibold text-on-omo transition-transform duration-150',
              tapping && 'scale-[0.97]',
            )}
          >
            <LifeBuoy className="size-3.5" />
            Get help with this booking
            {tapping ? (
              <span className="pointer-events-none absolute left-1/2 top-1/2 -ml-5 -mt-5 size-10 animate-tap rounded-full bg-on-omo" />
            ) : null}
          </div>
        </div>
      </div>
    </Screen>
  );
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2">
      <dt className="text-ink-3">{label}</dt>
      <dd className={cn('font-medium text-ink', mono && 'font-mono')}>{value}</dd>
    </div>
  );
}

function FormScreen({ view }: { view: PhoneView }) {
  return (
    <Screen>
      <AppBar title={`${scenario.company} Help`} back="Start a request" />
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
        <div className="rounded-xl border border-line bg-subtle p-3">
          <p className="flex items-center gap-1 text-[0.62rem] font-semibold uppercase tracking-wide text-ink-3">
            <ShieldCheck className="size-3 text-primary-ink" />
            This booking will be included
          </p>
          <p className="mt-1.5 text-[0.78rem] font-semibold leading-tight text-ink">{scenario.event.name}</p>
          <p className="mt-0.5 font-mono text-[0.65rem] text-ink-2">{bookingReference} · Paid</p>
        </div>

        <div>
          <p className="mb-1.5 text-[0.68rem] font-medium text-ink-2">What do you need help with?</p>
          <div className="min-h-24 rounded-xl border border-line-strong bg-surface p-2.5 text-[0.72rem] leading-snug text-ink">
            {view.messageDraft.length === 0 && !view.typingMessage ? (
              <span className="text-ink-3">Describe the problem…</span>
            ) : (
              <Typed text={view.messageDraft} caret={view.typingMessage} />
            )}
          </div>
        </div>

        <div
          className={cn(
            'mt-auto flex h-9 items-center justify-center gap-1.5 rounded-lg bg-omo text-[0.72rem] font-semibold text-on-omo transition-transform duration-150',
            view.sendPressed && 'scale-[0.97] opacity-90',
          )}
        >
          <SendHorizontal className="size-3.5" />
          Send request
        </div>
      </div>
    </Screen>
  );
}

function ReceivedScreen() {
  return (
    <Screen>
      <AppBar title={`${scenario.company} Help`} back="My requests" />
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-5 text-center">
        <span className="flex size-11 animate-rise items-center justify-center rounded-full bg-omo-soft text-omo">
          <CircleCheck className="size-6" />
        </span>
        <div className="animate-rise space-y-1 [animation-delay:80ms]">
          <p className="text-sm font-semibold text-ink">We have your request</p>
          <p className="font-mono text-[0.7rem] text-ink-2">{scenario.ticketReference}</p>
        </div>
        <StatusPill status="received" className="animate-rise [animation-delay:160ms]" />
        <p className="animate-rise text-[0.68rem] leading-snug text-ink-3 [animation-delay:240ms]">
          We will email {scenario.customer.email} when the team replies.
        </p>
      </div>
    </Screen>
  );
}

function RequestScreen({ view }: { view: PhoneView }) {
  return (
    <Screen>
      <AppBar title={`${scenario.company} Help`} back={scenario.ticketReference} />
      <div className="shrink-0 space-y-1.5 border-b border-line px-3 py-2.5">
        <p className="text-[0.74rem] font-semibold leading-tight text-ink">{scenario.subject}</p>
        <StatusPill key={view.status} status={view.status} className="animate-rise" />
      </div>

      <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden p-3">
        <Bubble side="right">{scenario.customerMessage}</Bubble>
        <Bubble side="left" author={`${scenario.agent.firstName} · ${scenario.company} Support`}>
          {scenario.reply}
        </Bubble>
        {view.followUpSent ? (
          <Bubble side="right" animate>
            {scenario.customerFollowUp}
          </Bubble>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-line p-2.5">
        <div className="flex min-h-8 flex-1 items-center rounded-lg border border-line-strong px-2.5 text-[0.7rem] text-ink">
          {view.followUpDraft.length === 0 && !view.typingFollowUp ? (
            <span className="text-ink-3">Write a reply…</span>
          ) : (
            <Typed text={view.followUpDraft} caret={view.typingFollowUp} />
          )}
        </div>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-omo text-on-omo">
          <SendHorizontal className="size-3.5" />
        </span>
      </div>
    </Screen>
  );
}

function Bubble({
  side,
  author,
  animate = false,
  children,
}: {
  side: 'left' | 'right';
  author?: string;
  animate?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={cn('max-w-[88%]', side === 'right' ? 'self-end' : 'self-start', animate && 'animate-rise')}>
      {author ? <p className="mb-0.5 text-[0.58rem] font-medium text-ink-3">{author}</p> : null}
      <p
        className={cn(
          'rounded-xl px-2.5 py-1.5 text-[0.68rem] leading-snug',
          side === 'right' ? 'rounded-br-sm bg-omo-soft text-ink' : 'rounded-bl-sm border border-line bg-subtle text-ink',
        )}
      >
        {children}
      </p>
    </div>
  );
}
