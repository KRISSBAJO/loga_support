import { ArrowRight, Check, Pause, Play, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';

/** How long each stage of the hero story stays on screen, in ms. The hero's clock uses the same numbers. */
export const relayDurations = [4200, 4200, 4800, 5600] as const;

/** What screen readers get: the whole story at once, instead of a region that keeps changing. */
const summary = [
  'Ada asks for her missing tickets.',
  'Omoshow verifies her booking and payment.',
  'The request is routed to the Bookings queue and Tunde, on call in Lagos, is paged.',
  'Tunde’s reply is reviewed by Kemi, then sent.',
];

const teal = '#2f9e8f';

function Avatar({ initials, tone }: { initials: string; tone: 'lilac' | 'teal' }) {
  return (
    <span className={'grid size-8 shrink-0 place-items-center rounded-full text-[.6875rem] font-semibold ' +
      (tone === 'lilac' ? 'bg-[#efe6ff] text-[#4b2f73]' : 'bg-[#dff2ee] text-[#1d5f56]')}>{initials}</span>
  );
}

/** Each stage has a shape of its own. They share one fixed box, so the page never moves. */
function Scene({ on, className, children }: { on: boolean; className: string; children: ReactNode }) {
  return (
    <div data-on={on} className={'relay-scene absolute bottom-0 left-0 flex max-w-full items-center gap-2.5 md:left-auto md:right-0 ' + className}>
      {children}
    </div>
  );
}

/**
 * The hero's story, kept small so the photo stays the picture. Four moments, each its own layout:
 * the customer's message, the facts her app vouches for, the queue and who is paged, and the
 * reviewed reply going out.
 */
export function RelayStory({ stage, paused, onTogglePause, still }: {
  stage: number;
  paused: boolean;
  onTogglePause: () => void;
  /** Reduced motion: show the last stage, with no clock and no pause button. */
  still: boolean;
}) {
  const at = still ? 3 : stage;
  return (
    <div className="flex items-end gap-2" data-paused={paused}>
      <ol className="sr-only" aria-label="How one request is relayed">
        {summary.map(line => <li key={line}>{line}</li>)}
      </ol>

      <div aria-hidden="true" className="relative h-14 min-w-0 flex-1 text-[#1d1724] md:w-[24rem] md:flex-none">
        {/* 1. A customer message: a bubble with her avatar. */}
        <Scene on={at === 0} className="relay-glass rounded-[1.375rem] rounded-bl-md py-2 pl-2 pr-4">
          <Avatar initials="AO" tone="lilac" />
          <span className="min-w-0 leading-tight">
            <span className="block text-[.6875rem] text-[#6f6679]">Ada · 21:38</span>
            <span className="block truncate text-[.8125rem] font-medium">My tickets never arrived</span>
          </span>
        </Scene>

        {/* 2. Facts from her app: signed chips, not her word for it. */}
        <Scene on={at === 1} className="relay-glass rounded-2xl py-2 pl-3 pr-2">
          <span className="flex items-center gap-1.5 whitespace-nowrap text-[.75rem] font-semibold text-[#4b2f73]">
            <ShieldCheck size={15} /> Omoshow
          </span>
          {[['booking', 'BK-7Q2M9X'], ['payment', 'paid']].map(([key, value], index) => (
            <span key={key} className="relay-chip whitespace-nowrap rounded-lg border border-[#e4dcf2] bg-white px-2 py-1.5 font-mono text-[.6875rem] max-[25rem]:last:hidden"
              style={{ transitionDelay: at === 1 ? 180 + index * 160 + 'ms' : '0ms' }}>
              <span className="text-[#6f6679]">{key} </span><span className="font-medium">{value}</span>
            </span>
          ))}
        </Scene>

        {/* 3. The queue in its colour, handed to whoever is awake. */}
        <Scene on={at === 2} className="relay-glass rounded-full py-1.5 pl-1.5 pr-4">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-[.75rem] font-semibold text-white" style={{ background: teal }}>
            <span className="size-1.5 rounded-full bg-white/80" /> Bookings
          </span>
          <ArrowRight size={14} className="shrink-0 text-[#9a91a4]" />
          <span className="relay-paged relative shrink-0 rounded-full"><Avatar initials="TA" tone="teal" /></span>
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-[.8125rem] font-semibold">Tunde paged</span>
            <span className="block whitespace-nowrap text-[.6875rem] text-[#6f6679]">Lagos · 21:40, awake</span>
          </span>
        </Scene>

        {/* 4. The answer: a dark reply bubble, with the review that let it out. */}
        <Scene on={at === 3} className="rounded-[1.375rem] rounded-br-md bg-[#1d1724] py-2 pl-4 pr-2 text-white ring-1 ring-white/15 shadow-[0_18px_40px_-18px_rgb(29_23_36/0.6)]">
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-[.8125rem] font-medium">Both tickets are on their way</span>
            <span className="flex items-center gap-1 whitespace-nowrap text-[.6875rem] text-white/65"><Check size={11} className="text-primary" /> Reviewed by Kemi · 3m 12s</span>
          </span>
          <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-[.6875rem] font-semibold text-[#1d1724]">TA</span>
        </Scene>
      </div>

      {!still && (
        <button type="button" onClick={onTogglePause}
          aria-label={paused ? 'Play the request story and photos' : 'Pause the request story and photos'}
          className="relay-glass relative grid size-10 shrink-0 place-items-center rounded-full text-[#4b4256] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
          {/* The ring fills for exactly as long as the stage is shown. */}
          <svg viewBox="0 0 40 40" aria-hidden="true" className="absolute inset-0 -rotate-90">
            <circle key={at} cx="20" cy="20" r="18" fill="none" stroke={at === 2 ? teal : '#b393f2'} strokeWidth="2"
              strokeLinecap="round" pathLength={100} strokeDasharray="100" className="relay-ring" style={{ animationDuration: relayDurations[at] + 'ms' }} />
          </svg>
          {paused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}
        </button>
      )}
    </div>
  );
}
