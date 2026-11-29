import { ChevronDown, Inbox, LoaderCircle, Lock, Mail, MessageSquare, SendHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { contextFields, inboxRows, scenario } from '../../content/scenario';
import { cn } from '../../lib/cn';
import { Avatar, TeamOnlyTag, VerifiedTag } from '../ui/Tags';
import type { DeskView } from './demoState';
import { Typed } from './Typed';

/**
 * The agent desk mock-up: inbox, conversation and context panel.
 * Large screens show all three; smaller screens show the one pane the current step is about,
 * which is also how the real desk is specified to behave on small screens.
 */
export function AgentDesk({ view }: { view: DeskView }) {
  const pane = (name: DeskView['focusPane']) => (view.focusPane === name ? 'flex' : 'hidden lg:flex');

  return (
    <div className="flex h-[30rem] w-full min-w-0 flex-col overflow-hidden rounded-xl border border-line-strong bg-surface shadow-card">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-subtle px-3">
        <span className="flex items-center gap-1.5 rounded-md border border-line bg-surface px-2 py-1 text-[0.7rem] font-semibold text-ink">
          <span className="size-2 rounded-sm bg-omo" />
          {scenario.company}
          <ChevronDown className="size-3 text-ink-3" />
        </span>
        <span className="text-[0.7rem] font-medium text-ink-3">Agent desk</span>
        <span className="ml-auto flex items-center gap-1.5 text-[0.7rem] text-ink-2">
          <span className="hidden sm:inline">{scenario.agent.name}</span>
          <Avatar initials={scenario.agent.initials} tone="primary" />
        </span>
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[10.5rem_minmax(0,1fr)_13rem] xl:grid-cols-[13rem_minmax(0,1fr)_14.5rem]">
        <InboxPane view={view} className={pane('inbox')} />
        <ConversationPane view={view} className={pane('conversation')} />
        <ContextPane view={view} className={pane('context')} />
      </div>
    </div>
  );
}

function PaneTitle({ icon, children, aside }: { icon?: ReactNode; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-3 text-[0.68rem] font-semibold uppercase tracking-wide text-ink-3">
      {icon}
      <span>{children}</span>
      {aside ? <span className="ml-auto normal-case tracking-normal">{aside}</span> : null}
    </div>
  );
}

function InboxPane({ view, className }: { view: DeskView; className: string }) {
  const count = inboxRows.length + (view.rowVisible ? 1 : 0);
  const owner = view.rowSelected ? scenario.agent.firstName : 'Unassigned';
  const waiting = view.replyPosted && view.waitingOn === 'customer' ? 'On customer' : 'now';

  return (
    <div className={cn('min-h-0 flex-col border-line lg:border-r', className)}>
      <PaneTitle
        icon={<Inbox className="size-3.5" />}
        aside={<span className="rounded-full bg-subtle px-1.5 py-0.5 text-[0.62rem] font-semibold text-ink-2">{count}</span>}
      >
        Inbox
      </PaneTitle>
      <ul className="min-h-0 flex-1 divide-y divide-line overflow-hidden">
        {view.rowVisible ? (
          <li
            className={cn(
              'relative animate-drop px-3 py-2.5 transition-colors duration-300',
              view.rowSelected ? 'bg-primary-soft' : 'bg-surface',
            )}
          >
            {!view.rowSelected ? (
              <span className="absolute left-1 top-3.5 flex size-1.5">
                <span className="absolute inline-flex size-full animate-ping-soft rounded-full bg-primary" />
                <span className="relative inline-flex size-1.5 rounded-full bg-primary" />
              </span>
            ) : null}
            <InboxRow
              initials={scenario.customer.initials}
              customer={scenario.customer.name}
              subject={scenario.subject}
              waiting={waiting}
              owner={owner}
              unread={!view.rowSelected}
            />
          </li>
        ) : null}
        {inboxRows.map((row) => (
          <li key={row.id} className="px-3 py-2.5">
            <InboxRow
              initials={row.initials}
              customer={row.customer}
              subject={row.subject}
              waiting={row.waiting}
              owner={row.owner}
              unread={false}
            />
          </li>
        ))}
      </ul>
      <p className="shrink-0 border-t border-line px-3 py-2 text-[0.62rem] text-ink-3">Sorted by next response due</p>
    </div>
  );
}

function InboxRow({
  initials,
  customer,
  subject,
  waiting,
  owner,
  unread,
}: {
  initials: string;
  customer: string;
  subject: string;
  waiting: string;
  owner: string;
  unread: boolean;
}) {
  return (
    <div className="flex items-start gap-2">
      <Avatar initials={initials} className="mt-0.5" />
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className={cn('truncate text-[0.72rem] text-ink', unread ? 'font-semibold' : 'font-medium')}>{customer}</span>
          <span className="shrink-0 text-[0.6rem] text-ink-3">{waiting}</span>
        </div>
        <p className={cn('truncate text-[0.68rem]', unread ? 'text-ink' : 'text-ink-2')}>{subject}</p>
        <p className="mt-0.5 truncate text-[0.6rem] text-ink-3">
          {scenario.company} Web · {owner}
        </p>
      </div>
    </div>
  );
}

function ConversationPane({ view, className }: { view: DeskView; className: string }) {
  if (!view.rowSelected) {
    return (
      <div className={cn('min-h-0 flex-col items-center justify-center gap-2 border-line p-6 text-center lg:border-r', className)}>
        <MessageSquare className="size-5 text-ink-3" />
        <p className="text-[0.75rem] text-ink-3">Select a conversation to see its timeline.</p>
      </div>
    );
  }

  const note = view.composerMode === 'note';

  return (
    <div className={cn('min-h-0 min-w-0 flex-col border-line lg:border-r', className)}>
      <div className="shrink-0 animate-fade space-y-1.5 border-b border-line px-3 py-2.5">
        <div className="flex items-baseline justify-between gap-2">
          <p className="truncate text-[0.8rem] font-semibold text-ink">{scenario.subject}</p>
          <span className="shrink-0 font-mono text-[0.62rem] text-ink-3">{scenario.ticketReference}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          <Field label="Owner" value={scenario.agent.firstName} />
          <Field label="Status" value="Open" />
          <Field key={view.waitingOn} label="Waiting on" value={view.waitingOn === 'customer' ? 'Customer' : 'Team'} flash />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col justify-end gap-2 overflow-hidden px-3 py-2.5 [mask-image:linear-gradient(to_bottom,transparent,#000_1.25rem)]">
        <Entry author={scenario.customer.name} meta={`Customer statement · ${scenario.capturedAt}`}>
          {scenario.customerMessage}
        </Entry>
        {view.notePosted ? (
          <Entry author={scenario.agent.firstName} meta="14:04" tone="note" tag={<TeamOnlyTag />}>
            {scenario.note}
          </Entry>
        ) : null}
        {view.replyPosted ? (
          <Entry author={scenario.agent.firstName} meta="Reply to customer · 14:05" tone="reply">
            {scenario.reply}
          </Entry>
        ) : null}
        {view.emailQueued && !view.customerReplied ? (
          <p className="flex animate-fade items-center gap-1.5 text-[0.62rem] text-ink-3">
            <Mail className="size-3" />
            Email notification saved with the reply · sending
          </p>
        ) : null}
        {view.customerReplied ? (
          <Entry author={scenario.customer.name} meta="Customer statement · 14:09">
            {scenario.customerFollowUp}
          </Entry>
        ) : null}
      </div>

      <div className={cn('shrink-0 border-t p-2 transition-colors duration-300', note ? 'border-note-line bg-note' : 'border-line bg-surface')}>
        <div className="mb-1.5 flex items-center gap-1 text-[0.66rem] font-medium">
          <span
            className={cn(
              'rounded-md px-2 py-1 transition-colors',
              !note ? 'bg-primary-soft text-primary-ink' : 'text-ink-3',
            )}
          >
            Reply to customer
          </span>
          <span
            className={cn(
              'rounded-md px-2 py-1 transition-colors',
              note ? 'border border-note-line bg-surface text-note-ink' : 'text-ink-3',
            )}
          >
            Internal note
          </span>
        </div>
        <div
          className={cn(
            'h-[3.4rem] overflow-hidden rounded-lg border px-2.5 py-1.5 text-[0.7rem] leading-snug text-ink',
            note ? 'border-note-line bg-note' : 'border-line-strong bg-surface',
          )}
        >
          <div className="flex h-full flex-col justify-end">
            {view.draft.length === 0 && !view.typing ? (
              <p className="self-start text-ink-3">{note ? 'Write a note for your team…' : 'Write a reply…'}</p>
            ) : (
              <p>
                <Typed text={view.draft} caret={view.typing} />
              </p>
            )}
          </div>
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <span className={cn('flex min-w-0 items-center gap-1 truncate text-[0.62rem]', note ? 'text-note-ink' : 'text-ink-3')}>
            {note ? <Lock className="size-3 shrink-0" /> : null}
            <span className="truncate">
              {note ? `Team only. ${scenario.customer.firstName} will not see this` : `Visible to ${scenario.customer.name}`}
            </span>
          </span>
          <span
            className={cn(
              'flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[0.68rem] font-semibold transition-transform duration-150',
              note ? 'border border-note-line bg-surface text-note-ink' : 'bg-primary text-on-primary',
              view.sendPressed && 'scale-95',
            )}
          >
            {note ? 'Add note' : 'Send reply'}
            {!note ? <SendHorizontal className="size-3" /> : null}
          </span>
        </div>
      </div>
    </div>
  );
}

function Field({ label, value, flash = false }: { label: string; value: string; flash?: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded border border-line bg-subtle px-1.5 py-0.5 text-[0.62rem] leading-none',
        flash && 'animate-fade',
      )}
    >
      <span className="text-ink-3">{label}</span>
      <span className="font-semibold text-ink">{value}</span>
    </span>
  );
}

function Entry({
  author,
  meta,
  tone = 'customer',
  tag,
  children,
}: {
  author: string;
  meta: string;
  tone?: 'customer' | 'note' | 'reply';
  tag?: ReactNode;
  children: ReactNode;
}) {
  const tones = {
    customer: 'border-line bg-subtle',
    note: 'border-note-line bg-note',
    reply: 'border-primary/30 bg-surface',
  } as const;
  return (
    <div className={cn('animate-rise rounded-lg border px-2.5 py-2', tones[tone])}>
      <div className="mb-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.62rem]">
        <span className="font-semibold text-ink">{author}</span>
        <span className="text-ink-3">{meta}</span>
        {tag ? <span className="ml-auto">{tag}</span> : null}
      </div>
      <p className="text-[0.7rem] leading-snug text-ink">{children}</p>
    </div>
  );
}

function ContextPane({ view, className }: { view: DeskView; className: string }) {
  return (
    <div className={cn('min-h-0 min-w-0 flex-col bg-subtle', className)}>
      <PaneTitle>Details</PaneTitle>
      {!view.rowSelected ? (
        <p className="p-3 text-[0.7rem] leading-snug text-ink-3">Customer and application context appear here when a conversation is open.</p>
      ) : (
        <div className="min-h-0 flex-1 space-y-3 overflow-hidden p-3">
          <div className="flex animate-fade items-center gap-2">
            <Avatar initials={scenario.customer.initials} className="size-7 text-[0.65rem]" />
            <div className="min-w-0">
              <p className="truncate text-[0.74rem] font-semibold text-ink">{scenario.customer.name}</p>
              <p className="truncate text-[0.62rem] text-ink-3">{scenario.customer.email}</p>
            </div>
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <p className="text-[0.62rem] font-semibold uppercase tracking-wide text-ink-3">Application context</p>
              {view.checkingContext ? <LoaderCircle className="size-3 animate-spin text-ink-3" /> : null}
            </div>
            <dl className="space-y-1">
              {contextFields.slice(0, view.contextCount).map((field) => (
                <div
                  key={field.key}
                  className="flex animate-rise flex-wrap items-baseline justify-between gap-x-2 rounded-lg border border-line bg-surface px-2.5 py-1.5"
                >
                  <dt className="shrink-0 text-[0.6rem] text-ink-3">{field.label}</dt>
                  <dd className="min-w-0 truncate font-mono text-[0.72rem] font-medium text-ink">{field.value}</dd>
                  <dd className="mt-1 basis-full">
                    <VerifiedTag capturedAt={scenario.capturedAt} />
                  </dd>
                </div>
              ))}
            </dl>
            {view.checkingContext ? <p className="text-[0.66rem] text-ink-3">Reading the signed snapshot…</p> : null}
          </div>

          {view.signatureVisible ? (
            <p className="flex animate-fade items-start gap-1.5 text-[0.62rem] leading-snug text-ink-3">
              <Lock className="mt-px size-3 shrink-0" />
              Signed by {scenario.company}’s backend. Snapshot is stored with the ticket.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
