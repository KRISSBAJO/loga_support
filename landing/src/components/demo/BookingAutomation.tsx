import { Check, GitBranch, Pause, Play, ShieldCheck, Ticket } from 'lucide-react';
import { useState } from 'react';
import { contextFields, scenario } from '../../content/scenario';
import { useInView } from '../../hooks/useInView';
import { useLoopPhase } from '../../hooks/useLoopPhase';
import { usePrefersReducedMotion } from '../../hooks/useMediaQuery';

const timings = [1800, 1700, 1700, 4600];
const steps = [
  { icon: Ticket, label: 'Find the booking', result: contextFields[0]?.value },
  { icon: ShieldCheck, label: 'Read payment status', result: 'Paid' },
  { icon: GitBranch, label: 'Route to team', result: 'Bookings' },
];

export function BookingAutomation() {
  const [ref, visible] = useInView<HTMLDivElement>({ threshold: 0.2 });
  const [paused, setPaused] = useState(false);
  const reduced = usePrefersReducedMotion();
  const phase = useLoopPhase(timings, visible && !paused, 3);
  return (
    <div ref={ref} className="booking-stage relative mt-10 grid min-h-[28rem] place-items-center overflow-hidden rounded-xl px-4 py-14 sm:mt-12 sm:min-h-[34rem]">
      <span className="absolute left-5 top-4 font-mono text-[0.68rem] uppercase tracking-widest text-ink-3">Omoshow / Sample workflow</span>
      {!reduced && <button type="button" aria-label={paused ? 'Resume booking animation' : 'Pause booking animation'} onClick={() => setPaused(value => !value)}
        className="absolute right-4 top-3 rounded-full border border-line-strong bg-surface p-2 text-ink-2">{paused ? <Play size={14} /> : <Pause size={14} />}</button>}
      <article className="booking-thread w-full max-w-[31rem] overflow-hidden rounded-xl border border-line-strong bg-surface text-ink">
        <header className="flex items-center justify-between border-b border-line px-5 py-3 text-xs">
          <span className="flex items-center gap-2 font-semibold"><Ticket size={15} /> Incoming ticket</span>
          <span className="font-mono text-ink-3">{scenario.ticketReference}</span>
        </header>
        <div className="p-5 sm:p-7">
          <p className="text-sm font-medium text-ink-2">{scenario.customer.name}</p>
          <p className="mt-2 text-xl font-medium leading-snug tracking-tight">“{scenario.customerMessage}”</p>
          <ol className="mt-6 border-t border-line pt-3">
            {steps.map(({ icon: Icon, label, result }, i) => <li key={label} className="flex min-h-10 items-center gap-2 border-b border-line text-xs sm:text-sm">
              <Icon size={15} className={phase >= i ? 'text-primary-ink' : 'text-ink-3'} />
              <span>{label}</span>
              <span className="ml-auto flex items-center gap-1.5 font-mono text-xs text-ink-2">
                {phase > i ? <><Check size={13} className="text-ok" />{result}</> : phase === i ? 'Working…' : 'Queued'}
              </span>
            </li>)}
          </ol>
          <p className="mt-4 text-xs font-medium text-primary-ink">{phase === 3 ? 'Ready for an agent in Bookings' : 'LogaSupport is processing the request…'}</p>
        </div>
      </article>
    </div>
  );
}
