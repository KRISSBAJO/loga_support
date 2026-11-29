import { CircleCheckBig, MousePointerClick, Plug, ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { howItWorks } from '../../content/site';
import { Container } from '../ui/Container';
import { Reveal } from '../ui/Reveal';
import { SectionHeading } from '../ui/SectionHeading';

const icons: readonly ReactNode[] = [
  <Plug key="plug" className="size-5" aria-hidden="true" />,
  <MousePointerClick key="click" className="size-5" aria-hidden="true" />,
  <ShieldCheck key="shield" className="size-5" aria-hidden="true" />,
  <CircleCheckBig key="check" className="size-5" aria-hidden="true" />,
];

export function HowItWorks() {
  return (
    <section id={howItWorks.id} aria-labelledby="how-title" className="border-t border-line py-24 lg:py-32">
      <Container>
        <SectionHeading id="how-title" eyebrow={howItWorks.eyebrow} title={howItWorks.title} lede={howItWorks.lede} />

        <ol className="mt-14 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {howItWorks.steps.map((step, index) => (
            <li key={step.title}>
              <Reveal delay={index * 80}>
                <div className="flex items-center gap-4">
                  <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-ink shadow-card">
                    {icons[index]}
                  </span>
                  {/* The rule that runs from each step toward the next. */}
                  <span aria-hidden="true" className="h-px flex-1 bg-line" />
                  <span className="font-mono text-[0.8125rem] text-ink-3">{String(index + 1).padStart(2, '0')}</span>
                </div>
                <h3 className="mt-5 text-lg font-semibold tracking-[-0.01em] text-ink">{step.title}</h3>
                <p className="mt-2 text-[0.9375rem] leading-relaxed text-ink-2">{step.body}</p>
              </Reveal>
            </li>
          ))}
        </ol>
      </Container>
    </section>
  );
}
