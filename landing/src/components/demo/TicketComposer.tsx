import { useEffect, useState } from 'react';
import { Check, GitBranch, Inbox, MessageSquare, Play, Workflow } from 'lucide-react';
import { contextFields, scenario } from '../../content/scenario';
import { usePrefersReducedMotion } from '../../hooks/useMediaQuery';

export const routingExamples = [
  { label: 'Missing tickets', message: scenario.customerMessage },
  { label: 'Refund request', message: 'Please refund my booking. I can no longer attend.' },
  { label: 'Venue access', message: 'Which entrance has step-free access?' },
];

function route(message: string) {
  if (/\b(refund|refunded|refunds|charged twice)\b/i.test(message))
    return { rule: 'Refund or duplicate charge', queue: 'Billing', reply: 'Billing has received your request and will review the charge.' };
  if (/step[- ]free|wheelchair|accessible|entrance/i.test(message))
    return { rule: 'Venue accessibility', queue: 'Venue support', reply: 'Our venue team has your question and will confirm the access details.' };
  if (/\btickets?\b/i.test(message) && /miss|never arrived|not received|didn.t arrive|cannot find/i.test(message))
    return { rule: 'Missing ticket delivery', queue: 'Bookings', reply: 'Our bookings team has your reference and will check ticket delivery.' };
  return { rule: 'Default intake rule', queue: 'General support', reply: 'Our support team has received your message and booking details.' };
}

export function TicketComposer({ initialMessage = scenario.customerMessage }: { initialMessage?: string }) {
  const [draft, setDraft] = useState<string>(initialMessage);
  const [run, setRun] = useState<{ message: string }>({ message: initialMessage });
  const [stage, setStage] = useState(0);
  const reducedMotion = usePrefersReducedMotion();
  const result = route(run.message);

  useEffect(() => {
    if (reducedMotion) { setStage(3); return; }
    const timers = [1, 2, 3].map(step => window.setTimeout(() => setStage(step), step * 580));
    return () => timers.forEach(timer => window.clearTimeout(timer));
  }, [run, reducedMotion]);

  function start(message: string) {
    if (!message.trim()) return;
    setStage(0);
    setRun({ message: message.trim() });
  }

  const steps = [
    { icon: MessageSquare, title: 'Attach booking', value: contextFields[0]?.value, wait: 'Reading booking' },
    { icon: GitBranch, title: 'Match rule', value: result.rule, wait: 'Checking message' },
    { icon: Inbox, title: 'Route ticket', value: result.queue, wait: 'Awaiting rule' },
  ];

  return (
    <div className="ticket-composer w-full overflow-hidden rounded-2xl border border-line-strong bg-surface text-left">
      <header className="flex items-center justify-between gap-3 border-b border-line bg-subtle px-5 py-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Workflow size={17} className="text-primary-ink" /> Routing simulator</h2>
        <span className="font-mono text-xs text-ink-2">{scenario.company} / Demo</span>
      </header>
      <div className="grid md:grid-cols-[1.08fr_1fr]">
        <p className="px-5 py-4 text-base leading-relaxed md:hidden">{run.message}</p>
        <form className="hidden md:flex flex-col gap-3 p-5 sm:p-6" onSubmit={event => { event.preventDefault(); start(draft); }}>
          <label htmlFor="sample-issue" className="text-sm font-semibold">Incoming message</label>
          <div className="flex flex-wrap gap-1.5">
            {routingExamples.map(example => <button type="button" key={example.label} aria-pressed={example.message === draft}
              className="rounded-full border border-line-strong px-2.5 py-1 text-xs text-ink-2 hover:border-primary aria-pressed:border-primary aria-pressed:bg-primary-soft aria-pressed:text-primary-ink"
              onClick={() => { setDraft(example.message); start(example.message); }}>{example.label}</button>)}
          </div>
          <textarea id="sample-issue" rows={3} maxLength={2000} value={draft} onChange={event => setDraft(event.target.value)}
            className="w-full resize-y rounded-xl border border-line-strong bg-subtle p-3 text-sm leading-relaxed text-ink" />
          <button type="submit" disabled={!draft.trim()} className="inline-flex items-center justify-center gap-2 self-start rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover disabled:opacity-50">
            <Play size={14} /> Run workflow
          </button>
        </form>
        <div className="flow-trace border-t border-line p-5 sm:border-l sm:border-t-0 sm:p-6">
          <ol>
            {steps.map(({ icon: Icon, title, value, wait }, index) => (
              <li key={title} className="relative flex gap-3 pb-4 last:pb-0">
                {index < 2 && <span aria-hidden="true" className="absolute bottom-0 left-4 top-8 w-px bg-line-strong" />}
                <span className={'relative grid size-8 shrink-0 place-items-center rounded-lg border transition-colors ' + (stage > index ? 'border-primary bg-primary-soft text-primary-ink' : 'border-line-strong bg-surface text-ink-3')}><Icon size={16} /></span>
                <div><p className="text-xs text-ink-2">{title}</p><p className="text-sm font-semibold">{stage > index ? value : wait}</p></div>
                {stage > index && <Check size={14} className="ml-auto mt-2 text-ok" />}
              </li>
            ))}
          </ol>
          <details className="mt-3 border-t border-line pt-3 text-sm md:hidden">
            <summary className="cursor-pointer font-medium text-primary-ink">Booking and payment details</summary>
            <dl className="mt-3 space-y-2">{contextFields.slice(0, 3).map(field => <div key={field.key} className="flex justify-between gap-3"><dt>{field.label}</dt><dd>{field.value}</dd></div>)}</dl>
          </details>
        </div>
      </div>
      <div aria-live="polite" className="border-t border-line bg-subtle px-5 py-3 text-sm text-ink-2">
        <span className="mr-2 font-semibold text-ink">Customer update</span>
        {stage === 3 ? result.reply : 'Routing the sample ticket…'}
      </div>
    </div>
  );
}
