import { useEffect, useState } from 'react';
import { ArrowRight, Pause, Play, Search } from 'lucide-react';
import supportPortrait from '../../assets/support-portrait.webp';
import ticketRoutingPhoto from '../../assets/ticket-routing.webp';
import deskPortrait from '../../assets/support-desk.webp';
import keyboardPhoto from '../../assets/support-keyboard.webp';
import { scenario } from '../../content/scenario';
import { useMediaQuery, usePrefersReducedMotion } from '../../hooks/useMediaQuery';
import { hero } from '../../content/site';
import { TicketComposer } from '../demo/TicketComposer';
import { HeroDemo } from '../demo/HeroDemo';
import { Container } from '../ui/Container';

const portraits = [supportPortrait, keyboardPhoto, ticketRoutingPhoto, deskPortrait];

export function Hero({ demoVisit }: { demoVisit: number }) {
  const [view, setView] = useState<'journey' | 'routing'>(demoVisit > 0 ? 'routing' : 'journey');
  const mobile = useMediaQuery('(max-width: 47.999rem)');
  const reducedMotion = usePrefersReducedMotion();
  const [paused, setPaused] = useState(false);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState('');
  const [submission, setSubmission] = useState<{ message: string; visit: number }>({ message: scenario.customerMessage, visit: 0 });
  const scenes = [
    { label: 'Ada · Customer', text: scenario.customerMessage },
    { label: 'LogaRelay · Verified context', text: 'Booking attached. Payment confirmed for Lagos Jazz Night.' },
    { label: 'LogaRelay · Routing', text: 'Missing ticket delivery rule matched. Assigned to Bookings.' },
    { label: 'Tunde · Agent reply', text: 'Hi Ada, your payment went through. I sent both tickets again. Could you check your inbox?' },
  ];
  useEffect(() => {
    if (reducedMotion || paused) return;
    const timer = window.setTimeout(() => setStep((step + 1) % 4), step === 3 ? 8000 : 6000);
    return () => window.clearTimeout(timer);
  }, [step, paused, reducedMotion]);
  const scene = scenes[reducedMotion ? 2 : step]!;
  return (
    <>
      <section id="concert-story" aria-labelledby="hero-title" className="relative isolate m-2 overflow-hidden rounded-[1.25rem] bg-[#30212e] text-white sm:m-4 sm:rounded-[2rem]">
        <div className="relative h-[clamp(11rem,53vw,16rem)] overflow-hidden md:absolute md:inset-0 md:-z-20 md:h-full">
          {portraits.map((src, index) => (
            <img key={src} src={src} alt="" width={1859} height={846}
              fetchPriority={index === 0 ? 'high' : 'low'}
              className={'absolute inset-0 h-full w-full object-cover object-[82%_center] md:object-[center_35%] motion-safe:transition-[opacity,transform] motion-safe:duration-1000 ' +
                (index === (reducedMotion ? 0 : step) ? 'opacity-100' : 'opacity-0 motion-safe:translate-x-2')} />
          ))}
          <div aria-hidden="true"
            className={'pointer-events-none absolute inset-0 bg-[linear-gradient(90deg,#784733_0%,#805039_23%,rgba(136,82,56,.62)_34%,transparent_43%)] motion-safe:transition-opacity motion-safe:duration-1000 ' +
              (!reducedMotion && portraits[step] === deskPortrait ? 'opacity-100' : 'opacity-0')} />
          {!reducedMotion && <button type="button" onClick={() => setPaused(!paused)}
            aria-label={paused ? 'Resume slideshow' : 'Pause slideshow'}
            className="absolute bottom-2 right-2 grid size-10 place-items-center rounded-full bg-black/60 text-white md:hidden">
            {paused ? <Play size={15} /> : <Pause size={15} />}
          </button>}
        </div>
        <div aria-hidden="true" className="hero-portrait-light hidden md:block pointer-events-none absolute inset-0 -z-10" />
        <div aria-hidden="true" className="hidden md:block absolute inset-0 -z-10 md:bg-[linear-gradient(90deg,rgba(31,15,14,.45),rgba(31,15,14,.24)_42%,transparent_65%)]" />
        <div className="landing-container hero-inner py-5 md:min-h-[min(83svh,54rem)] md:grid md:grid-cols-[1.25fr_1fr] md:items-center md:gap-10 md:py-12">
          <div className="md:py-12">
            <p className="mb-2 text-[.68rem] md:mb-2.5 md:text-[.8125rem] font-bold uppercase tracking-[.025em] text-white/90">Customer support platform</p>
            <h1 id="hero-title" className="text-[clamp(1.85rem,7.5vw,2.4rem)] md:text-[clamp(2.25rem,4.5vw,4.75rem)] font-medium leading-[1.04] tracking-[-.045em]">
              <span className="block">{hero.titleLead}</span><span className="block">{hero.titleAccent}</span>
            </h1>
            <p className="hidden md:block max-w-[52ch] text-pretty text-sm leading-[1.48] text-white/95 md:mt-6 md:text-lg">{hero.lede}</p>
            <label htmlFor="hero-request" className="sr-only md:not-sr-only md:mt-7 md:block md:text-sm md:font-semibold md:text-white">Try the routing demo</label>
            <form className="mt-4 md:mt-2 flex w-full max-w-[30rem] items-center gap-2 rounded-full bg-[#fffefa] py-1 pl-4 pr-1 text-[#24251f] shadow-sm focus-within:ring-2 focus-within:ring-white/70 focus-within:ring-offset-2 focus-within:ring-offset-[#4a3026]" onSubmit={event => {
              event.preventDefault();
              const message = draft.trim() || scenario.customerMessage;
              setSubmission(previous => ({ message, visit: previous.visit + 1 }));
              setView('routing');
              document.getElementById('ticket-demo')?.focus();
            }}>
              <Search size={16} aria-hidden="true" className="shrink-0 text-[#65675c]" />

              <input id="hero-request" maxLength={2000} value={draft}
                onChange={event => setDraft(event.target.value)} placeholder="Try a customer request"
                className="min-w-0 flex-1 truncate bg-transparent py-2 text-base outline-none sm:text-sm" />
              <button type="submit"
                className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 text-sm font-semibold text-on-primary hover:bg-primary-hover">
                {draft.trim() ? 'Route request' : 'Try demo'} <ArrowRight size={15} aria-hidden="true" />
              </button>
            </form>
          </div>
          <aside aria-label="Example ticket conversation" className="hidden md:block w-full max-w-72 self-end rounded-2xl bg-white p-4 text-[#211c28] shadow-xl md:justify-self-end lg:absolute lg:bottom-8 lg:right-8">
            <div className="flex items-center justify-between text-xs font-semibold text-[#63566a]">
              Omoshow demo
              {!reducedMotion && <button type="button" aria-label={paused ? 'Resume slideshow and conversation' : 'Pause slideshow and conversation'} onClick={() => setPaused(!paused)} className="rounded p-2 hover:bg-[#f3edf4]">{paused ? <Play size={14}/> : <Pause size={14}/>}</button>}
            </div>
            <div key={scene.label} className="hero-conversation min-h-20">
              <p className="my-2 text-sm font-semibold">{scene.label}</p>
              <p className="text-sm leading-relaxed">{scene.text}</p>
            </div>
          </aside>
        </div>
      </section>
      <section id="how" aria-label="Ticket routing demo" className="scroll-mt-24 bg-bg">
        <Container className="py-6 md:landing-space md:py-20">
          <div className="hidden md:block mx-auto text-center">
            <h2 id="demo-title" className="mx-auto max-w-[29ch] text-balance landing-heading">
              Every conversation starts with the <span className="text-primary-ink">right context.</span>
            </h2>
            <p className="mx-auto mt-6 max-w-[72ch] text-pretty text-base leading-relaxed text-ink-2 sm:text-xl">
              When a customer asks about missing tickets, LogaRelay attaches the booking and payment status, then routes the request to the team that can help.
            </p>
            <a href="#ticket-demo" onClick={() => setView('routing')} className="mt-9 inline-flex rounded-2xl bg-primary px-6 py-3 font-semibold text-on-primary hover:bg-primary-hover">Explore the automation</a>
          </div>
          <div aria-hidden="true" className="hidden md:block relative mx-auto mt-12 h-16 w-px bg-line-strong sm:mt-20 sm:h-24">
            <span className="absolute left-1/2 top-0 size-3 -translate-x-1/2 rounded-full bg-primary ring-4 ring-primary-soft motion-safe:animate-pulse" />
          </div>
          <div id="ticket-demo" tabIndex={-1} className="scroll-mt-32">
            <div className="hidden md:flex mb-6 justify-center">
              <div aria-label="Demo view" role="group" className="inline-flex rounded-lg border border-line-strong bg-surface p-1">
                {(['journey', 'routing'] as const).map(id => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}
                  className="rounded-md px-3 py-2 text-sm font-medium text-ink-2 aria-pressed:bg-primary-soft aria-pressed:text-primary-ink">{id === 'journey' ? 'Walkthrough' : 'Routing simulator'}</button>)}
              </div>
            </div>
            {!mobile && view === 'journey' ? <div className="rounded-2xl border border-line-strong bg-surface p-3 shadow-card sm:p-5"><HeroDemo showContext={demoVisit > 0} /></div> : <TicketComposer key={submission.visit} initialMessage={submission.message} />}
          </div>
        </Container>
      </section>
    </>
  );
}
