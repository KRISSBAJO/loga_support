import { useState } from 'react';
import { Inbox, Search } from 'lucide-react';
import { contextFields, inboxRows, scenario } from '../../content/scenario';
import { VerifiedTag } from '../ui/Tags';
import { cn } from '../../lib/cn';

const tickets = [
  {
    reference: scenario.ticketReference, customer: scenario.customer.name, subject: scenario.subject,
    message: scenario.customerMessage, reply: scenario.reply, team: 'Bookings',
    fields: contextFields, captured: scenario.capturedAt,
  },
  ...inboxRows.map(row => ({
    reference: row.id === 'venue' ? 'OMO-2H8N1' : 'OMO-9D3L5',
    customer: row.customer, subject: row.subject,
    message: row.id === 'venue' ? 'Which entrance should I use for step-free access?' : 'Can I transfer one of my tickets to a friend?',
    team: row.id === 'venue' ? 'Venue support' : 'Bookings', reply: '',
    fields: contextFields.filter(field => field.key === 'event_name'), captured: row.id === 'venue' ? '13:48' : '13:10',
  })),
];
const queues = ['All tickets', 'Bookings', 'Venue support'];

export function InboxPreview() {
  const [queue, setQueue] = useState('All tickets');
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState(scenario.ticketReference as string);
  const term = query.trim().toLowerCase();
  const matches = tickets.filter(ticket =>
    (queue === 'All tickets' || queue === ticket.team) &&
    [ticket.reference, ticket.customer, ticket.subject, ticket.message, ticket.reply, ...ticket.fields.map(field => field.value)]
      .some(value => value.toLowerCase().includes(term)),
  );
  const current = matches.find(ticket => ticket.reference === selection) ?? matches[0];

  return (
    <section aria-label="Sample agent inbox" className="card overflow-hidden shadow-lift">
      <header className="flex items-center gap-2 border-b border-line px-5 py-4 text-sm font-semibold">
        <Inbox size={17} className="text-primary-ink" /> Omoshow agent desk
        <span className="ml-auto text-xs font-normal text-ink-2">Sample workspace</span>
      </header>
      <div className="grid lg:grid-cols-[10rem_18rem_minmax(0,1fr)]">
        <nav aria-label="Team queues" className="border-b border-line bg-subtle p-4 lg:border-b-0 lg:border-r">
          <p className="mb-2 text-xs font-medium text-ink-2">Team queues</p>
          <div className="flex flex-wrap gap-1 lg:flex-col">
            {queues.map(name => (
              <button key={name} aria-pressed={queue === name} onClick={() => { setQueue(name); setQuery(''); }}
                className={cn('rounded-lg px-3 py-2 text-left text-sm', queue === name ? 'bg-primary-soft font-semibold text-primary-ink' : 'text-ink-2 hover:bg-surface')}>
                {name}
              </button>
            ))}
          </div>
        </nav>
        <div className="min-w-0 border-b border-line p-4 lg:border-b-0 lg:border-r">
          <label className="flex items-center gap-2 rounded-lg border border-line-strong px-2.5 focus-within:border-primary">
            <Search size={15} className="shrink-0 text-ink-2" />
            <input type="search" aria-label="Search sample tickets" placeholder="Search tickets or references" value={query}
              onChange={event => setQuery(event.target.value)} className="w-full min-w-0 bg-transparent py-2 text-sm text-ink outline-none" />
          </label>
          <p aria-live="polite" className="my-3 text-xs text-ink-2">{matches.length} {matches.length === 1 ? 'conversation' : 'conversations'}</p>
          <ul className="space-y-1">
            {matches.map(ticket => (
              <li key={ticket.reference}>
                <button aria-pressed={current?.reference === ticket.reference} onClick={() => setSelection(ticket.reference)}
                  className={cn('w-full rounded-lg border p-3 text-left', current?.reference === ticket.reference ? 'border-primary bg-primary-soft' : 'border-transparent hover:bg-subtle')}>
                  <span className="block text-sm font-semibold">{ticket.customer}</span>
                  <span className="block text-xs leading-relaxed text-ink-2">{ticket.subject}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="min-w-0 p-5 sm:p-6">
          {current ? (
            <>
              <p className="font-mono text-xs text-ink-2">{current.reference}</p>
              <h3 className="mt-2 text-xl font-semibold tracking-tight">{current.subject}</h3>
              <p className="mt-4 text-sm font-semibold">{current.customer}</p>
              <p className="mt-1 text-sm text-ink-2">{current.message}</p>
              <div className="my-5 rounded-xl border border-line bg-subtle p-4">
                <h4 className="text-sm font-semibold">Verified by {scenario.company}</h4>
                <VerifiedTag capturedAt={current.captured} className="mt-1 text-xs" />
                <dl className="mt-3 grid grid-cols-2 gap-3">
                  {current.fields.map(field => (
                    <div key={field.key}><dt className="text-xs text-ink-2">{field.label}</dt><dd className="text-sm font-medium">{field.value}</dd></div>
                  ))}
                </dl>
              </div>
              {current.reply && <><p className="text-sm font-semibold">{scenario.agent.name} · Agent</p><p className="mt-1 text-sm leading-relaxed text-ink-2">{current.reply}</p></>}
            </>
          ) : <div><p className="text-sm">No tickets match your search in this queue.</p><button className="mt-2 text-sm text-primary-ink underline" onClick={() => setQuery('')}>Clear search</button></div>}
        </div>
      </div>
    </section>
  );
}
