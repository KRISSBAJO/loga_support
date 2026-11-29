import { Check, Flag } from 'lucide-react';
import { useState } from 'react';
import { roadmap } from '../../content/site';
import { cn } from '../../lib/cn';
import { Container } from '../ui/Container';
import { Reveal } from '../ui/Reveal';
import { SectionHeading } from '../ui/SectionHeading';
import { panelId, tabId, TabList, type TabItem } from '../ui/Tabs';

const TABS = 'roadmap';

const tabs: readonly TabItem<string>[] = roadmap.releases.map((release) => ({
  id: String(release.number),
  label: (
    <>
      <span className="sm:hidden">R{release.number}</span>
      <span className="hidden sm:inline">Release {release.number}</span>
    </>
  ),
}));

/** The one place on the page that explains timing: pick a release, see what is in it and its gate. */
export function Roadmap() {
  const [active, setActive] = useState('1');
  const release = roadmap.releases.find((item) => String(item.number) === active) ?? roadmap.releases[0];

  if (!release) return null;
  const building = release.state === 'building';

  return (
    <section id={roadmap.id} aria-labelledby="roadmap-title" className="border-t border-line py-24 lg:py-32">
      <Container>
        <SectionHeading id="roadmap-title" eyebrow={roadmap.eyebrow} title={roadmap.title} lede={roadmap.lede} />

        <Reveal className="mx-auto mt-12 max-w-5xl">
          <div className="flex justify-center">
            <TabList idBase={TABS} label="Releases" items={tabs} value={active} onChange={setActive} />
          </div>

          <div
            role="tabpanel"
            id={panelId(TABS, active)}
            aria-labelledby={tabId(TABS, active)}
            className="card mt-6 overflow-hidden shadow-lift"
          >
            <div key={active} className="grid animate-fade lg:grid-cols-[minmax(0,1fr)_22rem]">
              <div className="p-6 sm:p-10">
                <p
                  className={cn(
                    'inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-xs font-medium',
                    building ? 'bg-primary-soft text-primary-ink' : 'border border-line text-ink-2',
                  )}
                >
                  {building ? (
                    <span className="relative flex size-1.5">
                      <span className="absolute inline-flex size-full animate-ping-soft rounded-full bg-primary" />
                      <span className="relative inline-flex size-1.5 rounded-full bg-primary" />
                    </span>
                  ) : null}
                  {release.stateLabel}
                </p>
                <h3 className="mt-4 text-2xl font-semibold tracking-[-0.02em] text-ink">
                  <span className="sr-only">Release {release.number}: </span>
                  {release.name}
                </h3>
                <ul className="mt-6 grid gap-x-8 gap-y-3 sm:grid-cols-2">
                  {release.highlights.map((highlight) => (
                    <li key={highlight} className="flex items-start gap-2.5 text-[0.9375rem] leading-snug text-ink-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
                      {highlight}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="border-t border-line bg-subtle p-6 sm:p-10 lg:border-l lg:border-t-0">
                <p className="flex items-center gap-2 text-[0.8125rem] font-semibold text-ink">
                  <Flag className="size-4" aria-hidden="true" />
                  {roadmap.gateLabel}
                </p>
                <p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-2">{release.gate}</p>
              </div>
            </div>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}
