import { Ban, Check, CircleHelp, Clock, ListChecks, Lock, ShieldCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { contextFields, scenario } from '../../content/scenario';
import { verified, type PillarId } from '../../content/site';
import { cn } from '../../lib/cn';
import { Container } from '../ui/Container';
import { Reveal } from '../ui/Reveal';

import { panelId, tabId, TabList, type TabItem } from '../ui/Tabs';
import { Avatar } from '../ui/Tags';

type Mode = 'ordinary' | 'product';

const TABS = 'compare';
const modes: readonly TabItem<Mode>[] = [
  { id: 'ordinary', label: verified.toggle.ordinary },
  { id: 'product', label: verified.toggle.product },
];

const pillarIcons: Record<PillarId, ReactNode> = {
  verified: <ShieldCheck className="size-4" aria-hidden="true" />,
  declared: <ListChecks className="size-4" aria-hidden="true" />,
  timestamped: <Clock className="size-4" aria-hidden="true" />,
};

export function VerifiedVsClaimed() {
  const [mode, setMode] = useState<Mode>('product');
  const [pillar, setPillar] = useState<PillarId>('verified');

  function choosePillar(id: PillarId) {
    setPillar(id);
    setMode('product');
  }

  return (
    <section id={verified.id} aria-labelledby="verified-title" className="scroll-mt-24 border-t border-line bg-bg landing-space">
      <Container>
        <span className="inline-flex rounded-md border border-line-strong px-2.5 py-1.5 font-mono text-xs uppercase tracking-wide text-ink-2">Verified context</span>
        <div className="mt-5 grid gap-5 md:grid-cols-[1.45fr_1fr] md:gap-12">
          <h2 id="verified-title" className="max-w-[17ch] text-balance landing-heading">{verified.title}</h2>
          <p className="max-w-md text-base leading-relaxed text-ink-2 sm:text-lg">Compare the same conversation with and without the booking details your app sends.</p>
        </div>

        <Reveal className="booking-stage mt-10 rounded-xl px-3 py-5 sm:px-7 sm:py-8 lg:px-12 lg:py-10">
          <div className="flex justify-center">
            <TabList idBase={TABS} label="Compare the same ticket" items={modes} value={mode} onChange={setMode} />
          </div>

          <div
            role="tabpanel"
            id={panelId(TABS, mode)}
            aria-labelledby={tabId(TABS, mode)}
            tabIndex={0}
            className="booking-thread mt-6 overflow-hidden rounded-xl border border-line-strong bg-surface"
          >
            <div key={mode} className="grid animate-fade  md:grid-cols-[minmax(0,1fr)_19rem]">
              {mode === 'ordinary' ? <OrdinaryTicket /> : <ProductTicket pillar={pillar} />}
            </div>
            <p className="border-t border-line px-5 py-4 text-center text-[0.9375rem] text-ink-2 sm:px-6">
              {mode === 'ordinary' ? verified.ordinary.caption : verified.product.caption}
            </p>
          </div>

          <ul className="mt-8 grid gap-4 border-t border-line-strong pt-4 md:grid-cols-3">
            {verified.pillars.map(item => {
              const active = mode === 'product' && pillar === item.id;
              return <li key={item.id}>
                <button type="button" onClick={() => choosePillar(item.id)} aria-pressed={active}
                  className="w-full rounded-lg px-3 py-3 text-left text-ink-2 transition-colors hover:bg-surface/60 aria-pressed:bg-surface aria-pressed:text-ink">
                  <span className="flex items-center gap-2 text-sm font-semibold">{pillarIcons[item.id]}{item.title}</span>
                  <span className="mt-1.5 block text-sm leading-relaxed">{item.body}</span>
                </button>
              </li>;
            })}
          </ul>
        </Reveal>
      </Container>
    </section>
  );
}

function Message({ from, children }: { from: 'customer' | 'agent'; children: ReactNode }) {
  const customer = from === 'customer';
  return (
    <div className={cn('flex gap-2.5', !customer && 'flex-row-reverse')}>
      <Avatar
        initials={customer ? scenario.customer.initials : scenario.agent.initials}
        tone="neutral"
        className="mt-0.5 size-7 text-[0.65rem]"
      />
      <div className={cn('max-w-[30rem] min-w-0', !customer && 'text-right')}>
        <p className="mb-1 text-xs text-ink-3">{customer ? scenario.customer.name : `${scenario.agent.firstName} · agent`}</p>
        <p
          className={cn(
            'inline-block rounded-2xl px-3.5 py-2.5 text-left text-sm leading-relaxed',
            customer ? 'rounded-tl-sm bg-subtle text-ink' : 'rounded-tr-sm border border-line bg-surface text-ink',
          )}
        >
          {children}
        </p>
      </div>
    </div>
  );
}

function PanelHeading({ children }: { children: ReactNode }) {
  return <p className="text-[0.8125rem] font-semibold text-ink">{children}</p>;
}

function OrdinaryTicket() {
  return (
    <>
      <div className="space-y-4 p-5 sm:p-6">
        {verified.ordinary.thread.map((message, index) => (
          <Message key={index} from={message.from}>
            {message.text}
          </Message>
        ))}
      </div>
      <aside className="border-t border-line p-5 sm:p-6 md:border-l md:border-t-0">
        <PanelHeading>{verified.ordinary.sidebarTitle}</PanelHeading>
        <dl className="mt-3 space-y-2">
          {[
            { label: 'Booking', value: 'Unknown' },
            { label: 'Event', value: '“Jazz night”, per the customer' },
            { label: 'Payment', value: 'Unknown' },
          ].map((row) => (
            <div key={row.label} className="rounded-xl border border-dashed border-line-strong px-3 py-2.5">
              <dt className="text-xs text-ink-3">{row.label}</dt>
              <dd className="mt-0.5 flex items-center gap-1.5 text-sm text-ink-2">
                <CircleHelp className="size-3.5 shrink-0 text-ink-3" aria-hidden="true" />
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-ink-3">{verified.ordinary.sidebarEmpty}</p>
      </aside>
    </>
  );
}

function ProductTicket({ pillar }: { pillar: PillarId }) {
  const fields = contextFields.filter((field) => field.key !== 'app_version');

  return (
    <>
      <div className="space-y-4 p-5 sm:p-6">
        <div>
          <p className="mb-2 inline-flex items-center rounded-full border border-line px-2.5 py-1 text-xs font-medium text-ink-2">
            {verified.product.statementLabel}
          </p>
          <Message from="customer">{verified.ordinary.thread[0].text}</Message>
        </div>
        <Message from="agent">{scenario.reply}</Message>
      </div>

      <aside className="border-t border-line p-5 sm:p-6 md:border-l md:border-t-0">
        <PanelHeading>{pillar === 'declared' ? verified.product.declaredTitle : verified.product.panelTitle}</PanelHeading>

        {pillar === 'declared' ? (
          <ul key="declared" className="mt-3 animate-fade space-y-2">
            {contextFields.map((field) => (
              <li key={field.key} className="flex items-center gap-2 rounded-xl border border-line px-3 py-2.5">
                <Check className="size-3.5 shrink-0 text-primary-ink" aria-hidden="true" />
                <code className="min-w-0 truncate font-mono text-[0.8125rem] text-ink">{field.key}</code>
                <span className="ml-auto font-mono text-xs text-ink-3">{field.type}</span>
              </li>
            ))}
            <li className="rounded-xl border border-danger/40 bg-danger-soft px-3 py-2.5">
              <span className="flex items-center gap-2">
                <Ban className="size-3.5 shrink-0 text-danger" aria-hidden="true" />
                <code className="min-w-0 truncate font-mono text-[0.8125rem] text-ink line-through decoration-danger/60">
                  {verified.product.rejected.key}
                </code>
              </span>
              <span className="mt-1 block text-xs font-medium text-danger">{verified.product.rejected.reason}</span>
            </li>
          </ul>
        ) : (
          <div key="facts" className="mt-3 animate-fade">
            <dl className="space-y-2">
              {fields.map((field) => (
                <div key={field.key} className="rounded-xl border border-line px-3 py-2.5">
                  <dt className="text-xs text-ink-3">{field.label}</dt>
                  <dd className="mt-0.5 font-mono text-sm font-medium text-ink">{field.value}</dd>
                  <dd className="mt-2 flex flex-wrap items-center gap-1.5 text-xs leading-none">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2 py-1 font-medium transition-colors duration-300',
                        pillar === 'verified' ? 'text-primary-ink' : 'text-ink-2',
                      )}
                    >
                      <ShieldCheck className="size-3" aria-hidden="true" />
                      Verified
                    </span>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors duration-300',
                        pillar === 'timestamped' ? 'bg-subtle font-medium text-ink' : 'text-ink-3',
                      )}
                    >
                      <Clock className="size-3" aria-hidden="true" />
                      captured {scenario.capturedAt}
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 flex items-start gap-1.5 text-xs leading-relaxed text-ink-3">
              <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {pillar === 'timestamped' ? verified.product.snapshot : verified.product.signedBy}
            </p>
          </div>
        )}
      </aside>
    </>
  );
}
