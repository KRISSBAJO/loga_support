import { InboxPreview } from './InboxPreview';
import { Check, Circle, CircleAlert, CircleCheck, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { scenario } from '../../content/scenario';
import { audiences, type AudienceKey } from '../../content/site';
import { cn } from '../../lib/cn';
import { Container } from '../ui/Container';
import { Reveal } from '../ui/Reveal';
import { SectionHeading } from '../ui/SectionHeading';
import { panelId, tabId, TabList, type TabItem } from '../ui/Tabs';
import { StatusPill } from '../ui/Tags';

const TABS = 'audience';
const tabs: readonly TabItem<AudienceKey>[] = audiences.items.map((item) => ({ id: item.key, label: item.tab }));

export function Audiences() {
  const [active, setActive] = useState<AudienceKey>('agent');
  const item = audiences.items.find((entry) => entry.key === active) ?? audiences.items[0];

  if (!item) return null;

  return (
    <section id={audiences.id} aria-labelledby="audiences-title" className="border-t border-line bg-bg landing-space">
      <Container>
        <SectionHeading id="audiences-title"  title={audiences.title} lede={audiences.lede} />

        <Reveal className="mt-5 md:mt-12">
          <div className="flex justify-center">
            <TabList idBase={TABS} label="Choose a view" items={tabs} value={active} onChange={setActive} />
          </div>

          <div
            role="tabpanel"
            id={panelId(TABS, item.key)}
            aria-labelledby={tabId(TABS, item.key)}
            className={item.key === 'agent' ? 'mt-8' : 'mt-10 grid items-center gap-10 lg:min-h-[25rem] lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-16'}
          >
            {item.key !== 'agent' && <div key={item.key} className="animate-fade">
              <h3 className="text-2xl font-semibold tracking-[-0.02em] text-ink">{item.title}</h3>
              <p className="mt-3 text-[0.9375rem] leading-relaxed text-ink-2">{item.body}</p>
              <ul className="mt-6 hidden space-y-3 md:block">
                {item.points.map((point) => (
                  <li key={point} className="flex items-start gap-2.5 text-[0.9375rem] leading-snug text-ink">
                    <Check className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
                    {point}
                  </li>
                ))}
              </ul>
            </div>}

            <div key={`${item.key}-visual`} aria-hidden={item.key === 'agent' ? undefined : true} className="min-w-0 animate-rise">
              {visuals[item.key]}
            </div>
          </div>
        </Reveal>
      </Container>
    </section>
  );
}

/** A plain product window: thin title bar, then the screen. */
function Window({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="card overflow-hidden shadow-lift">
      <div className="flex h-10 items-center gap-3 border-b border-line px-4">
        <span className="flex gap-1.5">
          <span className="size-2.5 rounded-full bg-line-strong" />
          <span className="size-2.5 rounded-full bg-line-strong" />
          <span className="size-2.5 rounded-full bg-line-strong" />
        </span>
        <span className="truncate text-[0.8125rem] text-ink-3">{title}</span>
      </div>
      <div className="p-5 sm:p-8">{children}</div>
    </div>
  );
}

function CustomerView() {
  return (
    <Window title={scenario.portalHost}>
      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
        <span className="size-3 rounded-sm bg-omo" />
        {scenario.company} Help
      </p>
      <p className="mt-5 text-2xl font-semibold tracking-[-0.02em] text-ink">Hi {scenario.customer.firstName}, how can we help?</p>
      <div className="mt-4 flex flex-wrap gap-2 text-sm font-semibold">
        <span className="rounded-lg bg-omo px-3.5 py-2 text-on-omo">Start a request</span>
        <span className="rounded-lg border border-line-strong px-3.5 py-2 text-ink">My requests</span>
      </div>

      <div className="mt-7 space-y-3">
        <div className="rounded-xl border border-line p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-semibold text-ink">{scenario.subject}</p>
            <StatusPill status="needsReply" className="px-2.5 py-1.5 text-xs" />
          </div>
          <p className="mt-2 line-clamp-2 text-[0.8125rem] leading-relaxed text-ink-2">
            {scenario.agent.firstName}: {scenario.reply}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line p-4">
          <p className="text-sm font-medium text-ink-2">Can I change the name on a ticket?</p>
          <StatusPill status="resolved" className="px-2.5 py-1.5 text-xs" />
        </div>
      </div>
    </Window>
  );
}

function AdminView() {
  return (
    <Window title="Workspace settings · Setup">
      <div className="grid gap-8 md:grid-cols-2">
        <div>
          <p className="text-[0.8125rem] font-semibold text-ink">Setup</p>
          <ol className="mt-3 space-y-3">
            {audiences.setupMilestones.map((milestone, index) => {
              const done = index < 3;
              const current = index === 3;
              return (
                <li key={milestone} className="flex items-center gap-2.5 text-sm">
                  {done ? (
                    <CircleCheck className="size-4 shrink-0 text-primary-ink" />
                  ) : (
                    <Circle className={cn('size-4 shrink-0', current ? 'text-ink-2' : 'text-line-strong')} />
                  )}
                  <span className={cn(done ? 'text-ink' : current ? 'font-medium text-ink' : 'text-ink-3')}>{milestone}</span>
                  {current ? <span className="ml-auto rounded-full bg-subtle px-2 py-0.5 text-xs text-ink-2">Next</span> : null}
                </li>
              );
            })}
          </ol>
        </div>

        <div>
          <p className="text-[0.8125rem] font-semibold text-ink">{scenario.company} Web · integration</p>
          <div className="mt-3 space-y-2">
            <div className="rounded-xl border border-line p-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-ink">
                <ShieldCheck className="size-4 text-ok" />
                Production
              </p>
              <p className="mt-1 text-[0.8125rem] text-ink-2">Last successful event at {scenario.capturedAt}</p>
            </div>
            <div className="rounded-xl border border-danger/40 bg-danger-soft p-3">
              <p className="flex items-center gap-1.5 text-sm font-medium text-danger">
                <CircleAlert className="size-4" />
                Sandbox
              </p>
              <p className="mt-1 text-[0.8125rem] text-ink">
                Latest failure: field <code className="font-mono">seat_map_url</code> is not declared
              </p>
            </div>
          </div>
        </div>
      </div>
    </Window>
  );
}

const visuals: Record<AudienceKey, ReactNode> = {
  customer: <CustomerView />,
  agent: <InboxPreview />,
  admin: <AdminView />,
};
