import { ArrowLeft, ArrowUpRight, BarChart3, BookOpen, Building2, Inbox, LifeBuoy, MessageSquareText, Siren, UsersRound, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useDeskSession } from '../../hooks/useDeskSession';
import { useTheme } from '../../hooks/useTheme';
import { cn } from '../../lib/cn';
import { Logo } from '../ui/Logo';

/**
 * The "View demo" page. It shows the real product, not a recording: a demo
 * workspace anyone can walk round, where nothing a visitor does is saved.
 *
 * One question chooses which side to show first. Then a list of things to look
 * at beside a live view of each. Every view can also be opened on its own in a
 * new tab, which is also what a small screen gets.
 */

type Audience = 'customers' | 'employees' | 'both';

interface Topic {
  id: string;
  group: 'Customer support' | 'Employee support';
  title: string;
  about: string;
  icon: LucideIcon;
  /** Where the live view is: a page of the desk, or the demo's own help center. */
  at: 'desk' | 'help-center';
}

const topics: Topic[] = [
  { id: 'inbox', group: 'Customer support', title: 'The inbox', about: 'Every open request, sorted by what is due next, with queues for each team.', icon: Inbox, at: 'desk' },
  { id: 'request', group: 'Customer support', title: 'One request', about: 'The conversation, a team-only note, and the booking your own app verified beside it.', icon: MessageSquareText, at: 'desk' },
  { id: 'help-center', group: 'Customer support', title: 'What your customer sees', about: 'The help center as a signed-in customer: their requests, your replies and your articles.', icon: LifeBuoy, at: 'help-center' },
  { id: 'incidents', group: 'Customer support', title: 'An incident', about: 'One problem, several customers: link their requests and tell them all at once.', icon: Siren, at: 'desk' },
  { id: 'knowledge', group: 'Customer support', title: 'Knowledge base', about: 'Articles your team writes once and your customers find for themselves.', icon: BookOpen, at: 'desk' },
  { id: 'customers', group: 'Customer support', title: 'Customers and their companies', about: 'Everyone from one company together, with what the team should know about them.', icon: Building2, at: 'desk' },
  { id: 'reports', group: 'Customer support', title: 'Reports', about: 'How fast you answer, what people ask about, and whether targets were met.', icon: BarChart3, at: 'desk' },
  { id: 'employee', group: 'Employee support', title: 'The employee desk', about: 'Requests from your own staff: a service catalog, a manager’s approval, and the steps to fulfil each one.', icon: UsersRound, at: 'desk' },
];

const audiences: { id: Audience; label: string; detail: string }[] = [
  { id: 'customers', label: 'Customers', detail: 'People who buy from us' },
  { id: 'employees', label: 'Employees', detail: 'Our own staff' },
  { id: 'both', label: 'Both', detail: 'One workspace, two desks' },
];

interface DemoInfo {
  available: boolean;
  desks?: string[];
  help_center_url?: string | null;
}

export function DemoPage() {
  const deskUrl = (import.meta.env.VITE_AGENT_DESK_URL || (import.meta.env.DEV ? 'http://localhost:4301/' : '/desk/')).replace(/\/?$/, '/');
  const [info, setInfo] = useState<DemoInfo | null | undefined>(undefined);
  const [audience, setAudience] = useState<Audience | null>(null);
  const [topicId, setTopicId] = useState('inbox');
  // Wears whichever of light and dark the visitor chose on the home page.
  useTheme();
  // Someone who already has a workspace is offered it, not a sign-up.
  const session = useDeskSession();

  useEffect(() => {
    document.title = 'Live demo';
    fetch(`${deskUrl}v1/demo`)
      .then((response) => (response.ok ? (response.json() as Promise<DemoInfo>) : null))
      .then(setInfo, () => setInfo(null));
  }, [deskUrl]);

  const shown = useMemo(
    () =>
      topics.filter(
        (topic) =>
          (audience === 'both' || (audience === 'employees') === (topic.group === 'Employee support')) &&
          (topic.group !== 'Employee support' || info?.desks?.includes('employee')) &&
          (topic.at !== 'help-center' || info?.help_center_url),
      ),
    [audience, info],
  );
  const topic = shown.find((entry) => entry.id === topicId) ?? shown[0];
  const urlOf = (entry: Topic) => (entry.at === 'help-center' ? `${info?.help_center_url}/?demo` : `${deskUrl}demo?topic=${entry.id}`);

  function choose(next: Audience) {
    setAudience(next);
    setTopicId(next === 'employees' ? 'employee' : 'inbox');
  }

  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink">
      <header className="border-b border-line">
        <div className="landing-container flex h-16 items-center justify-between gap-3">
          <a href="/" className="-ml-1 rounded-lg p-1" aria-label="Back to the home page">
            <Logo />
          </a>
          <div className="flex items-center gap-2">
            <a href="/" className="hidden items-center gap-1.5 rounded-full px-3 py-2 text-sm font-semibold text-ink-2 hover:text-ink sm:inline-flex">
              <ArrowLeft size={15} aria-hidden="true" />
              Back to site
            </a>
            <a href={session ? deskUrl : `${deskUrl}signup`} className="rounded-full bg-primary px-4 py-2 text-sm font-semibold text-on-primary hover:bg-primary-hover">
              {session ? 'Open your desk' : 'Start free'}
            </a>
          </div>
        </div>
      </header>

      <main className="landing-container flex-1 py-8 lg:py-10">
        {info === undefined && <p className="py-24 text-center text-sm text-ink-2">Opening the demo…</p>}

        {info !== undefined && !info?.available && (
          <div className="mx-auto max-w-lg py-24 text-center">
            <h1 className="text-3xl font-medium tracking-[-.03em]">The demo is not available just now.</h1>
            <p className="mt-3 text-ink-2">You can still start a free workspace and see it with your own data.</p>
            <a href={`${deskUrl}signup`} className="mt-6 inline-flex rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-on-primary hover:bg-primary-hover">
              Start free
            </a>
          </div>
        )}

        {info?.available && audience === null && (
          <div className="mx-auto max-w-xl py-10 lg:py-16">
            <p className="text-xs font-bold uppercase tracking-[.08em] text-ink-2">Live demo</p>
            <h1 className="mt-2 text-[clamp(2rem,5vw,3rem)] font-medium leading-[1.05] tracking-[-.04em]">Walk round a working desk.</h1>
            <p className="mt-3 text-ink-2">
              This is the product itself, filled in for a made-up ferry company. No sign-up and no email. Nothing you do in it is saved.
            </p>
            <fieldset className="mt-8">
              <legend className="text-sm font-semibold">Who will you help with it?</legend>
              <div className="mt-3 grid gap-2">
                {audiences
                  .filter((entry) => entry.id === 'customers' || info.desks?.includes('employee'))
                  .map((entry) => (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => choose(entry.id)}
                      className="flex items-center justify-between gap-4 rounded-2xl border border-line-strong bg-surface px-5 py-4 text-left transition-colors hover:border-ink hover:bg-subtle"
                    >
                      <span>
                        <span className="block font-semibold">{entry.label}</span>
                        <span className="block text-sm text-ink-2">{entry.detail}</span>
                      </span>
                      <ArrowUpRight size={18} className="shrink-0 text-ink-3" aria-hidden="true" />
                    </button>
                  ))}
              </div>
            </fieldset>
          </div>
        )}

        {info?.available && audience !== null && topic && (
          <div className="grid gap-6 lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-8">
            <nav aria-label="Things to look at">
              <button type="button" onClick={() => setAudience(null)} className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold text-ink-2 hover:text-ink">
                <ArrowLeft size={15} aria-hidden="true" />
                Change who you help
              </button>
              {(['Customer support', 'Employee support'] as const)
                .filter((group) => shown.some((entry) => entry.group === group))
                .map((group) => (
                  <div key={group} className="mb-5">
                    <p className="mb-2 text-xs font-bold uppercase tracking-[.08em] text-ink-3">{group}</p>
                    <ul className="grid gap-1">
                      {shown
                        .filter((entry) => entry.group === group)
                        .map((entry) => {
                          const active = entry.id === topic.id;
                          return (
                            <li key={entry.id}>
                              {/* On a small screen there is no room for the desk beside the list: each one opens on its own. */}
                              <a
                                href={urlOf(entry)}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-start gap-3 rounded-xl border border-line bg-surface px-3.5 py-3 lg:hidden"
                              >
                                <entry.icon size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <span className="min-w-0 flex-1">
                                  <span className="block text-sm font-semibold">{entry.title}</span>
                                  <span className="block text-sm text-ink-2">{entry.about}</span>
                                </span>
                                <ArrowUpRight size={16} className="mt-0.5 shrink-0 text-ink-3" aria-hidden="true" />
                              </a>
                              <button
                                type="button"
                                onClick={() => setTopicId(entry.id)}
                                aria-current={active ? 'true' : undefined}
                                className={cn(
                                  'hidden w-full items-start gap-3 rounded-xl px-3.5 py-3 text-left transition-colors lg:flex',
                                  active ? 'bg-primary-soft text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink',
                                )}
                              >
                                <entry.icon size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
                                <span className="min-w-0">
                                  <span className="block text-sm font-semibold text-ink">{entry.title}</span>
                                  {active && <span className="mt-0.5 block text-sm text-ink-2">{entry.about}</span>}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                    </ul>
                  </div>
                ))}
              <a href={`${deskUrl}signup`} className="mt-2 hidden w-full justify-center rounded-full bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary hover:bg-primary-hover lg:inline-flex">
                Start free with your own data
              </a>
            </nav>

            <section aria-label={topic.title} className="hidden min-w-0 lg:block">
              <div className="mb-3 flex items-center justify-between gap-4">
                <p className="text-sm text-ink-2">
                  <span className="font-semibold text-ink">Live.</span> Click anything. Nothing you do here is saved.
                </p>
                <a href={urlOf(topic)} target="_blank" rel="noreferrer" className="inline-flex shrink-0 items-center gap-1.5 text-sm font-semibold text-ink hover:underline">
                  Open in a new tab
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              </div>
              <div className={cn('overflow-hidden rounded-2xl border border-line-strong bg-surface shadow-[0_24px_60px_-30px_rgba(11,13,18,.35)]', topic.at === 'help-center' && 'mx-auto max-w-md')}>
                <iframe key={topic.id} src={urlOf(topic)} title={`Live demo: ${topic.title}`} className="block h-[min(46rem,calc(100vh-13rem))] min-h-[32rem] w-full border-0" />
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
