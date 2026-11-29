import { useState } from 'react';
import { ArrowUpRight, Inbox, MessagesSquare, Send, PanelTop, Layers, VenetianMask } from 'lucide-react';
import { features, type FeatureKey } from '../../content/site';
import { useInView } from '../../hooks/useInView';
import { Container } from '../ui/Container';
import { FeatureVisual } from './FeatureVisuals';

const tasks = {
  inbox: { label: 'Assign a ticket', icon: Inbox },
  modes: { label: 'Write a reply', icon: MessagesSquare },
  delivery: { label: 'Track delivery', icon: Send },
  statuses: { label: 'View customer updates', icon: PanelTop },
  isolation: { label: 'Separate workspaces', icon: Layers },
  redaction: { label: 'Redact personal data', icon: VenetianMask },
} satisfies Record<FeatureKey, { label: string; icon: typeof Inbox }>;

export function Features() {
  const [selected, setSelected] = useState<FeatureKey>('inbox');
  const [ref, inView] = useInView<HTMLDivElement>({});
  const feature = features.items.find(item => item.key === selected)!;
  return (
    <section id={features.id} aria-labelledby="features-title" className="scroll-mt-24 bg-bg landing-space">
      <Container>
        <div className="mb-9 flex flex-wrap items-end justify-between gap-5 sm:mb-12">
          <h2 id="features-title" className="max-w-[17ch] text-balance landing-heading">Inside the support workspace.</h2>
          <a href="#audiences" className="inline-flex items-center gap-2 border-b border-line-strong pb-1 text-sm font-semibold text-ink hover:border-primary-ink">Explore the inbox <ArrowUpRight size={16} /></a>
        </div>
        <div className="grid overflow-hidden rounded-[2rem] border border-line booking-stage lg:grid-cols-[.8fr_1.65fr]">
          <div role="group" aria-label="Choose a support task" className="grid grid-cols-2 content-center gap-2 bg-[#2b262e] p-4 sm:p-7 lg:grid-cols-1 lg:p-8">
            {features.items.map(item => {
              const { icon: Icon, label } = tasks[item.key];
              return <button type="button" key={item.key} aria-pressed={selected === item.key} aria-controls="feature-preview"
                onClick={() => setSelected(item.key)}
                className="flex min-h-12 items-center gap-2 rounded-xl px-3 py-3 text-left text-sm font-medium text-[#eee8ef] transition-colors hover:bg-white/10 focus-visible:outline-white aria-pressed:bg-primary aria-pressed:text-on-primary sm:gap-3 sm:px-4 sm:text-base">
                <Icon size={17} className="shrink-0" aria-hidden="true" />{label}
              </button>;
            })}
          </div>
          <div id="feature-preview" ref={ref} className="min-w-0 self-center px-5 py-8 sm:p-10 lg:p-12">
            <div key={selected} className="mx-auto max-w-xl motion-safe:animate-fade">
              <h3 className="text-balance text-2xl font-medium leading-tight tracking-tight text-ink sm:text-3xl">{feature.title}</h3>
              <p className="mt-2 max-w-[54ch] text-base leading-relaxed text-ink-2">{feature.body}</p>
              <div aria-hidden="true" className="mt-6 flex min-h-60 items-center rounded-2xl border border-line bg-surface p-4 shadow-card sm:p-6">
                <FeatureVisual kind={selected} active={inView} />
              </div>
            </div>
          </div>
        </div>
      </Container>
    </section>
  );
}
