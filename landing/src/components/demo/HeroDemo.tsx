import { Pause, Play } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { demoSteps, scenario } from '../../content/scenario';
import { useInView } from '../../hooks/useInView';
import { usePrefersReducedMotion } from '../../hooks/useMediaQuery';
import { cn } from '../../lib/cn';
import { AgentDesk } from './AgentDesk';
import { deriveDemoView } from './demoState';
import { PhoneMock } from './PhoneMock';
import { useDemoPlayer } from './useDemoPlayer';

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

/**
 * The self-running product demo. It loops through one ticket's life, can be paused,
 * and each step can be jumped to. With reduced motion it does not auto-play and every
 * step is shown in its finished state.
 */
export function HeroDemo({ showContext }: { showContext: boolean }) {
  const reducedMotion = usePrefersReducedMotion();
  const [ref, inView] = useInView<HTMLDivElement>({ rootMargin: '0px 0px -10% 0px' });
  const pageVisible = usePageVisible();

  const durations = useMemo(() => demoSteps.map((step) => step.duration), []);
  const player = useDemoPlayer(durations, { initialStep: showContext ? demoSteps.findIndex(step => step.id === 'context') : 0, autoPlay: !reducedMotion && !showContext, active: inView && pageVisible });

  const current = demoSteps[player.step] ?? demoSteps[0];
  // Under reduced motion nothing types or slides: each step appears complete.
  const t = reducedMotion ? player.duration : player.elapsed;
  const view = useMemo(() => deriveDemoView(player.step, t), [player.step, t]);

  if (!current) return null;
  const phoneActive = current.surface === 'phone';

  return (
    <div ref={ref}>
      <div className="flex items-stretch gap-2 sm:gap-3">
        <button
          type="button"
          onClick={player.toggle}
          aria-label={player.playing ? 'Pause the demo' : 'Play the demo'}
          className="inline-flex w-11 shrink-0 items-center justify-center rounded-xl border border-line-strong bg-surface text-ink transition-colors hover:border-ink-3 sm:w-12"
        >
          {player.playing ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
        </button>

        <ol className="grid min-w-0 flex-1 grid-cols-6 gap-1 sm:gap-2" aria-label="Demo steps">
          {demoSteps.map((step, index) => {
            const active = index === player.step;
            const fill = active ? player.progress : index < player.step ? 1 : 0;
            return (
              <li key={step.id} className="min-w-0">
                <button
                  type="button"
                  onClick={() => player.goTo(index)}
                  aria-current={active ? 'step' : undefined}
                  aria-label={`Step ${index + 1} of ${demoSteps.length}: ${step.label}`}
                  className={cn(
                    'group flex h-full w-full flex-col gap-2 rounded-xl border px-2 pb-2 pt-0 text-left transition-colors sm:px-3',
                    active ? 'border-line-strong bg-surface shadow-card' : 'border-transparent hover:bg-surface/70',
                  )}
                >
                  <span className="block h-0.5 w-full overflow-hidden rounded-full bg-line" aria-hidden="true">
                    <span
                      className="block h-full origin-left bg-primary"
                      style={{ transform: `scaleX(${fill})`, transition: active ? 'transform 80ms linear' : 'none' }}
                    />
                  </span>
                  <span className="flex items-center justify-center gap-2 lg:justify-start">
                    <span
                      className={cn(
                        'font-mono text-[0.7rem] font-medium transition-colors',
                        active ? 'text-primary-ink' : 'text-ink-3 group-hover:text-ink-2',
                      )}
                    >
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span
                      className={cn(
                        'hidden truncate text-[0.8rem] font-medium transition-colors lg:inline',
                        active ? 'text-ink' : 'text-ink-3 group-hover:text-ink-2',
                      )}
                    >
                      {step.label}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {/* The caption is the text equivalent of what the mock-ups are showing. */}
      <div className="mt-5 min-h-[5.5rem] sm:min-h-[4rem]">
        <p key={current.id} className="animate-fade">
          <span className="block text-base font-semibold tracking-[-0.01em] text-ink sm:text-lg">{current.title}</span>
          <span className="mt-1 block max-w-3xl text-sm leading-relaxed text-ink-2 sm:text-[0.95rem]">
            {current.description}
          </span>
        </p>
      </div>

      {/* The mock-ups are illustrations; the step list below carries the same story for assistive tech. */}
      <div aria-hidden="true" className="mt-4 grid items-center gap-6 lg:grid-cols-[15.5rem_minmax(0,1fr)] xl:gap-8">
        <div className={cn(phoneActive ? 'block' : 'hidden lg:block')}>
          <SurfaceLabel active={phoneActive}>Customer · {scenario.company} app</SurfaceLabel>
          <PhoneMock view={view.phone} />
        </div>
        <div className={cn('min-w-0', phoneActive ? 'hidden lg:block' : 'block')}>
          <SurfaceLabel active={!phoneActive}>Agent desk · {scenario.company} workspace</SurfaceLabel>
          <AgentDesk view={view.desk} />
        </div>
      </div>

      <ol className="sr-only">
        {demoSteps.map((step) => (
          <li key={step.id}>
            {step.title}. {step.description}
          </li>
        ))}
      </ol>

    </div>
  );
}

function SurfaceLabel({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <p
      className={cn(
        'mb-3 flex items-center justify-center gap-2 font-mono text-[0.68rem] uppercase tracking-[0.12em] transition-colors duration-300 lg:justify-start',
        active ? 'text-ink' : 'text-ink-3',
      )}
    >
      <span className={cn('size-1.5 rounded-full transition-colors duration-300', active ? 'bg-primary' : 'bg-line-strong')} />
      {children}
    </p>
  );
}
