import { Check } from 'lucide-react';
import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { codeSamples } from '../../content/codeSamples';
import { docsUrl } from '../../lib/docsUrl';
import { integrate } from '../../content/site';
import { tokenize, type TokenKind } from '../../lib/highlight';
import { Container } from '../ui/Container';
import { CopyButton } from '../ui/CopyButton';

import { BookingAutomation } from '../demo/BookingAutomation';
import { panelId, tabId, TabList, type TabItem } from '../ui/Tabs';

const TABS = 'integrate';

// Token colours sit on the dark code surface in both themes.
const tokenColor: Record<TokenKind, string> = {
  plain: '',
  comment: 'text-code-dim',
  string: 'text-[#9fd6ae]',
  keyword: 'text-primary',
  number: 'text-[#f0b89a]',
};

/** Renders `code` spans written with backticks in the content strings. */
function withInlineCode(text: string): ReactNode {
  return text.split('`').map((part, index) =>
    index % 2 === 1 ? (
      <code key={index} className="rounded bg-subtle px-1 py-0.5 font-mono text-[0.85em] text-ink">
        {part}
      </code>
    ) : (
      <Fragment key={index}>{part}</Fragment>
    ),
  );
}

export function Integrate() {
  const [showCode, setShowCode] = useState(false);
  const [activeId, setActiveId] = useState<string>(codeSamples[0]?.id ?? '');
  const sample = codeSamples.find((item) => item.id === activeId) ?? codeSamples[0];
  const tabs: readonly TabItem<string>[] = useMemo(
    () => codeSamples.map((item) => ({ id: item.id, label: item.tab })),
    [],
  );
  const tokens = useMemo(() => (sample ? tokenize(sample.code) : []), [sample]);

  if (!sample) return null;

  return (
    <section id={integrate.id} aria-labelledby="integrate-title" className="border-t border-line landing-space">
      <Container>
        <span className="inline-flex rounded-md border border-line-strong px-2.5 py-1.5 font-mono text-xs uppercase tracking-wide text-ink-2">Developer automation</span>
        <div className="mt-5 grid gap-5 md:grid-cols-[1.45fr_1fr] md:gap-12">
          <h2 id="integrate-title" className="max-w-[17ch] text-balance landing-heading">From missing tickets to the right team.</h2>
          <div className="max-w-md">
            <p className="text-base leading-relaxed text-ink-2 sm:text-lg">Your app sends the booking details. LogaRelay checks the payment status and routes the request to the team that handles ticket delivery.</p>
            <a href="#integration-examples" aria-expanded={showCode} aria-controls="integration-examples" onClick={() => setShowCode(true)}
              className="mt-5 inline-flex rounded font-mono text-xs font-medium uppercase tracking-wide text-primary-ink hover:underline">View integration code →</a>
          </div>
        </div>
        <div className="hidden md:block"><BookingAutomation /></div>
        <div id="integration-examples" hidden={!showCode} className="mx-auto mt-10 max-w-4xl scroll-mt-24">          <div className="flex justify-center">
            <TabList idBase={TABS} label="Integration examples" items={tabs} value={sample.id} onChange={setActiveId} />
          </div>

          {/* The code panel is the section's one visual. */}
          <div
            role="tabpanel"
            id={panelId(TABS, sample.id)}
            aria-labelledby={tabId(TABS, sample.id)}
            className="mt-6 overflow-hidden rounded-2xl border border-code-line bg-code-bg shadow-lift"
          >
            <div className="flex items-center justify-between gap-3 border-b border-code-line px-4 py-2.5 sm:px-5">
              <span className="flex min-w-0 items-center gap-3">
                <span aria-hidden="true" className="hidden gap-1.5 sm:flex">
                  <span className="size-2.5 rounded-full bg-code-line" />
                  <span className="size-2.5 rounded-full bg-code-line" />
                  <span className="size-2.5 rounded-full bg-code-line" />
                </span>
                <span className="truncate font-mono text-[0.8125rem] text-code-dim">{sample.filename}</span>
              </span>
              <CopyButton text={sample.code} label={sample.tab} />
            </div>
            <pre
              key={sample.id}
              tabIndex={0}
              aria-label={`${sample.title}, code sample`}
              className="quiet-scroll max-h-[32rem] animate-fade overflow-auto px-4 py-5 font-mono text-[0.8125rem] leading-[1.75] text-code-ink focus-visible:outline-primary sm:px-6"
            >
              <code>
                {tokens.map((token, index) =>
                  token.kind === 'plain' ? (
                    <Fragment key={index}>{token.text}</Fragment>
                  ) : (
                    <span key={index} className={tokenColor[token.kind]}>
                      {token.text}
                    </span>
                  ),
                )}
              </code>
            </pre>
          </div>
          <p className="mt-3 text-center text-xs text-ink-3">{integrate.disclaimer}</p>
          <p className="mt-5 text-center">
            <a href={docsUrl} className="text-sm font-semibold text-primary-ink underline underline-offset-4 hover:text-ink">{integrate.docsLink}</a>
          </p>

          <div key={sample.id} className="mt-10 animate-fade">
            <h3 className="text-center text-lg font-semibold tracking-[-0.01em] text-ink">{sample.title}</h3>
            <ul className="mt-5 grid gap-x-8 gap-y-3 sm:grid-cols-3">
              {sample.points.map((point) => (
                <li key={point} className="flex items-start gap-2.5 text-[0.9375rem] leading-snug text-ink-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-primary-ink" aria-hidden="true" />
                  <span>{withInlineCode(point)}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </Container>
    </section>
  );
}
