import { BookOpen, Check, Mail, ThumbsUp, ShieldCheck, Sparkles } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { ai, type AiStepKey } from '../../content/site';
import { useInView } from '../../hooks/useInView';
import { useLoopPhase } from '../../hooks/useLoopPhase';
import { useMediaQuery, usePrefersReducedMotion } from '../../hooks/useMediaQuery';
import { cn } from '../../lib/cn';
import { Typed } from '../demo/Typed';

import { Reveal } from '../ui/Reveal';

export function AiLoop() {
  const mobile = useMediaQuery('(max-width: 47.999rem)');
  const [expanded, setExpanded] = useState(false);
  return (
    <section id={ai.id} aria-labelledby="ai-title" className="relative overflow-hidden border-t border-line bg-bg landing-space">
      <div className="landing-container">
        <Reveal className="mx-auto text-center">
          <h2 id="ai-title" className="mx-auto max-w-[27ch] text-balance landing-heading">
            {ai.titleLead} <span className="text-primary-ink">{ai.titleAccent}</span>
          </h2>
          <p className="mx-auto mt-6 max-w-[72ch] text-pretty text-base leading-relaxed text-ink-2 sm:text-xl">{ai.lede}</p>
          <button type="button" aria-expanded={expanded} aria-controls="ai-content" onClick={() => setExpanded(!expanded)} className="mt-5 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-on-primary md:hidden">{expanded ? 'Hide workflow' : 'Preview AI workflow'}</button>
          <a href="#ai-workflow" className="mt-9 hidden md:inline-flex rounded-2xl bg-primary px-6 py-3 font-semibold text-on-primary hover:bg-primary-hover">Preview the workflow</a>
          <p className="mt-3 text-sm text-ink-3">{ai.eyebrow} · {ai.tag}</p>
        </Reveal>
        <div id="ai-content" hidden={mobile && !expanded}>
        <div className="relative isolate mt-14 sm:mt-20">
          <div aria-hidden="true" className="absolute inset-y-0 left-1/2 -z-10 w-px bg-line-strong" />
          <div aria-hidden="true" className="mx-auto mb-12 grid size-9 place-items-center rounded-full bg-[#faee89] font-semibold text-black">?</div>
          <ol id="ai-workflow" tabIndex={-1} className="grid scroll-mt-32 gap-14 md:gap-28 xl:gap-[9.5rem]">
            {ai.steps.map(step => <li key={step.key}><StepCard step={step} /></li>)}
          </ol>
          <span aria-hidden="true" className="mx-auto mt-8 grid size-9 place-items-center rounded-full bg-[#507e38] text-white"><ThumbsUp size={16} /></span>
        </div>

        <ul className="mx-auto mt-20 grid max-w-5xl gap-px overflow-hidden rounded-2xl border border-line bg-line sm:grid-cols-3 lg:mt-28">
          {ai.principles.map((principle, index) => (
            <li key={principle.title} className="bg-surface">
              <Reveal delay={index * 80} className="h-full p-7 lg:p-9">
                <ShieldCheck className="h-5 w-5 text-primary-ink" aria-hidden="true" />
                <h3 className="mt-4 text-lg font-semibold tracking-[-0.02em] text-ink">{principle.title}</h3>
                <p className="mt-1.5 text-[0.9375rem] leading-relaxed text-ink-2">{principle.body}</p>
              </Reveal>
            </li>
          ))}
        </ul>
        </div>
      </div>
    </section>
  );
}

function StepCard({ step }: { step: (typeof ai.steps)[number] }) {
  const [ref, inView] = useInView<HTMLElement>({ rootMargin: '-30% 0px -30% 0px' });
  return (
    <article ref={ref} className="ai-workflow-card relative grid items-center gap-7 rounded-[2.25rem] border border-line-strong bg-[#f3f3f1] p-6 dark:bg-subtle sm:p-9 md:min-h-[20.5rem] md:grid-cols-2 md:gap-12">
      <h3 className="max-w-[25ch] self-start text-balance text-[clamp(1.5rem,2.1vw,2rem)] font-medium leading-[1.18] tracking-[-.034em] text-ink">{step.title}</h3>
      <p className="sr-only">{step.body}</p>
      <div aria-hidden="true" className="w-full min-w-0 max-w-[31rem] justify-self-center md:col-start-2 md:row-start-1">
        <StepVisual kind={step.key} active={inView} />
      </div>
    </article>
  );
}

function StepVisual({ kind, active }: { kind: AiStepKey; active: boolean }) {
  if (kind === 'draft') return <DraftVisual active={active} />;
  if (kind === 'approve') return <ApproveVisual active={active} />;
  return <LearnVisual active={active} />;
}

/** The frame every visual sits in: a quiet inset that reads as a piece of the product. */
function Stage({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('relative p-1 sm:p-2', className)}>{children}</div>;
}

const FACTS = [
  { label: 'Booking', value: 'OMS-48213' },
  { label: 'Payment', value: 'Captured once' },
  { label: 'Event', value: 'Harbour Jazz Night' },
] as const;

/** The draft, as text and verified facts. Facts are emphasised so the reader sees where each came from. */
const DRAFT: readonly { text: string; fact?: boolean }[] = [
  { text: 'Hi Amara, I can see ' },
  { text: 'one captured payment', fact: true },
  { text: ' for booking ' },
  { text: 'OMS-48213', fact: true },
  { text: '. The second line on your statement is a hold, and it will drop off by itself.' },
];
const DRAFT_LENGTH = DRAFT.reduce((total, part) => total + part.text.length, 0);

/** Counts up through the draft's characters while `playing`, and resets when it stops. */
function useTypedCount(length: number, playing: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!playing) {
      setCount(0);
      return;
    }
    if (count >= length) return;
    const timer = window.setTimeout(() => setCount((current) => Math.min(length, current + 2)), 30);
    return () => window.clearTimeout(timer);
  }, [playing, count, length]);
  return count;
}

const DRAFT_PHASES = [1100, 3600, 3200, 500] as const;

/** Stage one: the verified facts are there first; the draft is written from them, with its sources. */
function DraftVisual({ active }: { active: boolean }) {
  const reduced = usePrefersReducedMotion();
  const phase = useLoopPhase(DRAFT_PHASES, active, 2);
  const writing = phase === 1 || phase === 2;
  const typed = useTypedCount(DRAFT_LENGTH, writing && !reduced);
  const count = reduced ? DRAFT_LENGTH : typed;
  const done = count >= DRAFT_LENGTH;

  let remaining = count;
  return (
    <Stage>
      <ul className="flex flex-wrap gap-2">
        {FACTS.map((fact) => (
          <li key={fact.label} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs">
            <ShieldCheck className="h-3.5 w-3.5 text-primary-ink" />
            <span className="text-ink-3">{fact.label}</span>
            <span className="font-semibold text-ink">{fact.value}</span>
          </li>
        ))}
      </ul>

      <div className={cn('mt-3 rounded-xl border border-line bg-surface p-4 shadow-card transition-opacity duration-300', phase === 3 && 'opacity-0')}>
        <p className="flex items-center gap-1.5 text-xs font-medium text-primary-ink">
          <Sparkles className="h-3.5 w-3.5" />
          Suggested reply
        </p>
        <p className="mt-2.5 min-h-[6.5rem] text-sm leading-relaxed text-ink">
          {count === 0 ? (
            <span className="flex flex-col gap-2 pt-1">
              <span className="h-2.5 w-11/12 animate-pulse rounded-full bg-subtle" />
              <span className="h-2.5 w-9/12 animate-pulse rounded-full bg-subtle" />
              <span className="h-2.5 w-7/12 animate-pulse rounded-full bg-subtle" />
            </span>
          ) : (
            DRAFT.map((part, index) => {
              const shown = part.text.slice(0, Math.max(0, remaining));
              remaining -= part.text.length;
              if (!shown) return null;
              return part.fact ? (
                <mark key={index} className="rounded bg-primary-soft px-1 py-0.5 font-medium text-primary-ink">
                  {shown}
                </mark>
              ) : (
                <span key={index}>{shown}</span>
              );
            })
          )}
          {count > 0 && !done && <Typed text="" caret />}
        </p>
        <p className={cn('mt-3 flex items-center gap-1.5 border-t border-line pt-3 text-xs text-ink-3 transition-opacity duration-500', done ? 'opacity-100' : 'opacity-0')}>
          <BookOpen className="h-3.5 w-3.5" />
          Built from 2 verified facts and this conversation
        </p>
      </div>
    </Stage>
  );
}

const APPROVE_PHASES = [1900, 650, 3400, 450] as const;

/** Stage two: the draft waits. A person presses the button, and only then is it sent. */
function ApproveVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(APPROVE_PHASES, active, 2);
  const sent = phase === 2;
  return (
    <Stage>
      <div className={cn('rounded-xl border border-line bg-surface p-4 shadow-card transition-opacity duration-300', phase === 3 && 'opacity-0')}>
        <p className="flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-medium text-primary-ink">
            <Sparkles className="h-3.5 w-3.5" />
            Suggested reply
          </span>
          <span className={cn('rounded-full px-2 py-0.5 font-medium transition-colors duration-300', sent ? 'bg-ok-soft text-ok' : 'bg-note text-note-ink')}>
            {sent ? 'Sent' : 'Waiting for you'}
          </span>
        </p>
        <p className="mt-2.5 text-sm leading-relaxed text-ink">
          Hi Amara, I can see one captured payment for booking OMS-48213. The second line is a hold, and it will drop off by itself.
        </p>

        <div className="relative mt-4 h-10">
          <div className={cn('absolute inset-0 flex gap-2 transition-all duration-300', sent && 'pointer-events-none translate-y-1 opacity-0')}>
            <span className="inline-flex h-10 items-center rounded-lg border border-line px-3.5 text-sm font-medium text-ink-2">Edit</span>
            <span
              className={cn(
                'relative inline-flex h-10 flex-1 items-center justify-center rounded-lg bg-primary text-sm font-semibold text-on-primary transition-transform duration-150',
                phase === 1 && 'scale-[0.97]',
              )}
            >
              Approve and send
              {phase === 1 && <span className="absolute right-6 top-1/2 h-8 w-8 -translate-y-1/2 animate-tap rounded-full bg-on-primary/40" />}
            </span>
          </div>
          <div className={cn('absolute inset-0 flex items-center gap-2.5 rounded-lg bg-ok-soft px-3.5 text-sm text-ok transition-all duration-500', sent ? 'opacity-100' : 'translate-y-1 opacity-0')}>
            <span className="grid h-5 w-5 place-items-center rounded-full bg-ok text-white">
              <Check className="h-3 w-3" strokeWidth={3} />
            </span>
            <span className="font-medium">Approved by Tunde</span>
            <span className="ml-auto flex items-center gap-1.5 text-xs">
              <Mail className="h-3.5 w-3.5" />
              Emailed to Amara
            </span>
          </div>
        </div>
      </div>
    </Stage>
  );
}

const LESSONS = [
  { ticket: 'Charged twice for Harbour Jazz Night', lesson: 'A second charge is usually an authorisation hold.' },
  { ticket: 'Is there step-free access?', lesson: 'Step-free entrance is on the Dock Street side.' },
  { ticket: 'Ticket email never arrived', lesson: 'Tickets are also under Bookings in the app.' },
] as const;

const LEARN_PHASES = [1300, 1300, 1300, 3000, 450] as const;

/** Stage three: resolved tickets on the left, what each one taught on the right, arriving in step. */
function LearnVisual({ active }: { active: boolean }) {
  const phase = useLoopPhase(LEARN_PHASES, active, 3);
  const shown = phase === 4 ? 0 : Math.min(phase + 1, LESSONS.length);
  return (
    <Stage>
      <ul className="space-y-2">
        {LESSONS.map((item, index) => {
          const visible = index < shown;
          return (
            <li
              key={item.ticket}
              className={cn(
                'rounded-xl border border-line bg-surface px-3.5 py-3 shadow-card transition-all duration-500',
                visible ? 'opacity-100' : 'translate-y-2 opacity-0',
              )}
            >
              {/* The resolved ticket, then what it taught, read top to bottom. */}
              <span className="flex min-w-0 items-center gap-2 text-xs text-ink-3">
                <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full bg-ok text-white">
                  <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
                </span>
                <span className="truncate">Resolved · {item.ticket}</span>
              </span>
              <span className="mt-1.5 flex min-w-0 items-start gap-2 text-[0.8125rem] font-medium leading-snug text-ink">
                <BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary-ink" />
                {item.lesson}
              </span>
            </li>
          );
        })}
      </ul>
      <p className={cn('mt-3 flex items-center gap-2 rounded-xl bg-primary-soft px-3.5 py-2.5 text-xs font-medium text-primary-ink transition-opacity duration-500', phase === 3 ? 'opacity-100' : 'opacity-0')}>
        <Sparkles className="h-3.5 w-3.5 shrink-0" />
        Next similar request: a draft is ready for review
      </p>
    </Stage>
  );
}
