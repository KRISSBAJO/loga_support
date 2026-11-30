import { Banknote, Building2, Cog, Gauge, LayoutDashboard, LogOut, Mail, Plug, RotateCw, ScrollText, ShieldUser, TrendingUp, UserRoundSearch } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Loading } from "../components/Loading.tsx";
import { Eyebrow, NavHeading, NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { ApiError, request } from "../lib/api.ts";
import { BRAND_NAME } from "../lib/brand.tsx";
import { clockTime, timeAgo } from "../lib/time.ts";
import { pillButton } from "../lib/ui.tsx";
import { cell, Problem, Stat, Table, useOps } from "./kit.tsx";
import { GrowthPage, MoneyPage, OperatorsPage, PeoplePage, UsagePage, WorkspacesPage, type OperatorMe } from "./SiteAdmin.tsx";
import { fieldClass as authField, primaryButton as authButton, Question, Shell } from "../signup/Shell.tsx";

// The operations console, for the people who run the platform. It shows whether
// the system is healthy and lets an operator un-stick it. It never shows what
// customers wrote, their names or their addresses. Reached at /ops.

interface Overview {
  queue: { ready: number; scheduled: number; running: number; failed: number };
  workspaces: number;
  open_tickets: number;
  deliveries: { stuck: number; failed: number };
}
interface Job {
  id: string;
  task: string;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  run_at: string;
  running: boolean;
}
interface Delivery {
  id: string;
  workspace_id: string;
  workspace: string;
  reference: string;
  status: string;
  error: string | null;
  created_at: string;
}
interface IntegrationFailure {
  workspace: string;
  application: string;
  environment: string;
  error_code: string;
  error_message: string;
  created_at: string;
}
interface AuditEntry {
  by: string;
  action: string;
  target: string | null;
  workspace: string | null;
  created_at: string;
}

const TABS = [
  { name: "Overview", group: "Platform", icon: LayoutDashboard, title: "Platform health", about: "Whether the platform is working right now. Red means someone should look." },
  { name: "Workspaces", group: "Platform", icon: Building2, title: "Workspaces", about: "Every company on the platform: its plan, its people and how busy it is. Nothing their customers wrote is shown here." },
  { name: "People", group: "Platform", icon: UserRoundSearch, title: "People", about: "Find anyone who can sign in, see which workspaces they belong to, and end their sessions if an account is at risk." },
  { name: "Money", group: "Platform", icon: Banknote, title: "Subscriptions", about: "What is being paid for, in each currency, and the workspaces whose payment needs attention. Card details are never held here." },
  { name: "Growth", group: "Platform", icon: TrendingUp, title: "Growth", about: "Registrations, new workspaces, what became of trials, and which workspaces are busy or have gone quiet." },
  { name: "Usage", group: "Platform", icon: Gauge, title: "Usage", about: "The parts that cost the most to run, by workspace, over the last thirty days: AI, connected apps, Slack and stored files." },
  {
    name: "Jobs",
    group: "Health",
    icon: Cog,
    title: "Background jobs",
    about: "Jobs that are running, have failed at least once, or have given up. Healthy jobs waiting their turn are not listed.",
  },
  {
    name: "Deliveries",
    group: "Health",
    icon: Mail,
    title: "Notification emails",
    about: "Emails that failed or have waited more than five minutes. Replaying one is recorded here and in that workspace's own audit log.",
  },
  {
    name: "Integrations",
    group: "Health",
    icon: Plug,
    title: "Rejected requests",
    about: "Requests from connected applications that were rejected in the last seven days, newest first.",
  },
  { name: "Operators", group: "Console", icon: ShieldUser, title: "Operators", about: "The people who can use this console, and what each may do. Everything any of them does is recorded under their name." },
  { name: "Activity", group: "Console", icon: ScrollText, title: "Operator activity", about: "The last 200 things operators did in this console, and who did them." },
] as const;
const GROUPS = ["Platform", "Health", "Console"] as const;
type Tab = (typeof TABS)[number]["name"];
const button = pillButton;

export function OpsApp() {
  // undefined: checking. false: signed out. true: signed in. "off": no console on this server.
  const [signedIn, setSignedIn] = useState<boolean | "off" | undefined>(undefined);
  const [tab, setTab] = useState<Tab>("Overview");
  const [me, setMe] = useState<OperatorMe | null>(null);

  const check = useCallback(async () => {
    try {
      setMe(await request<OperatorMe>("/v1/ops/me"));
      setSignedIn(true);
    } catch (caught) {
      setSignedIn(caught instanceof ApiError && caught.status === 404 ? "off" : false);
    }
  }, []);

  useEffect(() => {
    document.title = `Operations · ${BRAND_NAME}`;
    void check();
  }, [check]);

  if (signedIn === undefined) return <Loading size="page" />;
  if (signedIn === "off") {
    return (
      <Centered>
        <p className="max-w-sm text-center">
          The operations console is switched off on this server. Set <code className="font-mono">OPERATOR_ACCESS_KEY</code> (at least 32
          characters) and restart the API to turn it on.
        </p>
      </Centered>
    );
  }
  if (!signedIn) return <OperatorSignIn onSignedIn={check} />;

  const current = TABS.find((item) => item.name === tab)!;
  const signOut = () => void request<void>("/v1/ops/session", { method: "DELETE" }).then(() => setSignedIn(false));

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Console sections" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={BRAND_NAME} subtitle="Site admin" />
        <div className="quiet-scroll -mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {GROUPS.map((group) => (
            <div key={group}>
              <NavHeading>{group}</NavHeading>
              <div className="space-y-0.5">
                {TABS.filter((item) => item.group === group).map((item) => (
                  <NavItem key={item.name} icon={item.icon} label={item.name === "Deliveries" ? "Emails" : item.name === "Integrations" ? "Rejected requests" : item.name} count={null} active={tab === item.name} onClick={() => setTab(item.name)} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="shrink-0 border-t border-line-strong/60 pt-3">
          {me && (
            <p className="mb-1 px-2.5 text-xs leading-snug text-muted">
              <span className="block truncate font-semibold text-ink">{me.name}</span>
              {me.platform_key ? "Signed in with the shared key" : `${me.role[0]!.toUpperCase()}${me.role.slice(1)}`}
            </p>
          )}
          <NavItem icon={LogOut} label="Sign out" count={null} active={false} onClick={signOut} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-5xl px-6 py-8 sm:px-10 sm:py-12">
          {/* Small screens have no sidebar, so the sections sit above the page. */}
          <div className="mb-8 flex flex-wrap items-center gap-1.5 md:hidden">
            {TABS.map((item) => (
              <button
                key={item.name}
                onClick={() => setTab(item.name)}
                aria-current={tab === item.name ? "page" : undefined}
                className={`rounded-full px-3.5 py-1.5 font-medium ${tab === item.name ? "bg-primary text-on-primary" : "bg-sunken text-muted"}`}
              >
                {item.name}
              </button>
            ))}
            <button onClick={signOut} className="ml-auto text-xs text-muted underline-offset-2 hover:underline">
              Sign out
            </button>
          </div>

          <PageHeading trail={`Operations / ${current.name}`} title={current.title}>
            {current.about}
          </PageHeading>
          {tab === "Overview" && <OverviewTab onOpen={setTab} />}
          {tab === "Jobs" && <JobsTab />}
          {tab === "Deliveries" && <DeliveriesTab />}
          {tab === "Integrations" && <IntegrationsTab />}
          {tab === "Workspaces" && me && <WorkspacesPage me={me} />}
          {tab === "People" && me && <PeoplePage me={me} />}
          {tab === "Money" && <MoneyPage />}
          {tab === "Growth" && <GrowthPage />}
          {tab === "Usage" && <UsagePage />}
          {tab === "Operators" && me && <OperatorsPage me={me} />}
          {tab === "Activity" && <ActivityTab />}
        </div>
      </div>
    </div>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="grid h-full place-items-center bg-surface px-6 text-sm leading-relaxed text-muted">{children}</div>;
}

function OperatorSignIn({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  // Operators sign in as themselves. The shared key is for setting up the first one, and for getting back in.
  const [withKey, setWithKey] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [key, setKey] = useState("");
  // Asked for once the password has been accepted, for an operator with two-step sign-in.
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    try {
      await request<void>("/v1/ops/session", { method: "POST", body: withKey ? { key } : { email: email.trim(), password, ...(needsCode ? { code: code.trim() } : {}) } });
      setKey("");
      setPassword("");
      setCode("");
      await onSignedIn();
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "two_step_required") {
        setNeedsCode(true);
        return;
      }
      setError(
        caught instanceof ApiError && caught.status === 429
          ? "Too many attempts. Wait a minute."
          : caught instanceof ApiError && caught.code === "two_step_wrong"
            ? caught.message
            : withKey
              ? "That operator key is not correct."
              : "That email and password do not match an operator.",
      );
    }
  }

  return (
    <Shell>
      <Question title="Site admin" hint="For the people who run the platform. Everything done here is recorded under your name.">
        <form onSubmit={submit}>
          {withKey ? (
            <label className="block text-sm font-medium">
              Platform key
              <input type="password" autoComplete="off" value={key} onChange={(event) => setKey(event.target.value)} className={`${authField} mt-2`} required autoFocus />
            </label>
          ) : (
            <>
              <label className="block text-sm font-medium">
                Email
                <input type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} className={`${authField} mt-2`} required autoFocus />
              </label>
              <label className="mt-4 block text-sm font-medium">
                Password
                <input type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className={`${authField} mt-2`} required />
              </label>
              {needsCode && (
                <label className="mt-4 block text-sm font-medium">
                  Code from your authenticator app
                  <input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} className={`${authField} mt-2 tracking-[0.2em]`} placeholder="123 456" required autoFocus />
                  <span className="mt-1.5 block text-xs font-normal text-muted">Lost your phone? Enter one of your recovery codes instead.</span>
                </label>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-4 py-2.5 text-sm text-danger">
              {error}
            </p>
          )}
          <button type="submit" className={`${authButton} mt-5 w-full`}>
            Sign in
          </button>
          <button
            type="button"
            onClick={() => {
              setWithKey(!withKey);
              setError(null);
            }}
            className="mt-4 w-full text-center text-xs text-muted underline-offset-2 hover:underline"
          >
            {withKey ? "Sign in with your own account" : "Use the platform key instead (first-time setup, or locked out)"}
          </button>
        </form>
      </Question>
    </Shell>
  );
}

function OverviewTab({ onOpen }: { onOpen: (tab: Tab) => void }) {
  const { data, error } = useOps<Overview>("/v1/ops/overview");
  return (
    <>
      <Problem text={error} />
      {data && (
        <>
          <div className="mb-3">
            <Eyebrow>Background jobs</Eyebrow>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Waiting to run" value={data.queue.ready} />
            <Stat label="Running now" value={data.queue.running} />
            <Stat label="Scheduled, including retries" value={data.queue.scheduled} onClick={() => onOpen("Jobs")} />
            <Stat label="Gave up after every attempt" value={data.queue.failed} bad onClick={() => onOpen("Jobs")} />
          </div>
          <div className="mb-3 mt-10">
            <Eyebrow>Notification emails</Eyebrow>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Failed" value={data.deliveries.failed} bad onClick={() => onOpen("Deliveries")} />
            <Stat label="Waiting more than 5 minutes" value={data.deliveries.stuck} bad onClick={() => onOpen("Deliveries")} />
          </div>
          <div className="mb-3 mt-10">
            <Eyebrow>Platform</Eyebrow>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Workspaces" value={data.workspaces} onClick={() => onOpen("Workspaces")} />
            <Stat label="Open tickets across all workspaces" value={data.open_tickets} />
          </div>
        </>
      )}
    </>
  );
}

function JobsTab() {
  const { data, error, load, setError } = useOps<{ jobs: Job[] }>("/v1/ops/jobs");
  const retry = (id: string) =>
    request<void>(`/v1/ops/jobs/${id}/retry`, { method: "POST", body: {} }).then(load, () => setError("That job could not be retried. It may be running or already done."));
  return (
    <>
      <Problem text={error} />
      <Table head={["Job", "Attempts", "Last error", "Next run", ""]} empty={data?.jobs.length === 0 && "No jobs are in trouble."}>
        {data?.jobs.map((job) => (
          <tr key={job.id}>
            <td className={cell}>
              <span className="font-medium">{job.task}</span>
              <span className="block text-xs text-muted">#{job.id}</span>
            </td>
            <td className={`${cell} tabular-nums ${job.attempts >= job.max_attempts ? "font-semibold text-danger" : ""}`}>
              {job.attempts} of {job.max_attempts}
            </td>
            <td className={`${cell} max-w-md break-words font-mono text-xs`}>{job.last_error ?? "—"}</td>
            <td className={cell}>{job.running ? "Running now" : clockTime(job.run_at)}</td>
            <td className={`${cell} text-right`}>
              <button className={button} disabled={job.running} onClick={() => void retry(job.id)}>
                <RotateCw size={14} aria-hidden="true" />
                Retry now
              </button>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}

function DeliveriesTab() {
  const { data, error, load, setError } = useOps<{ deliveries: Delivery[] }>("/v1/ops/deliveries");
  const replay = (delivery: Delivery) =>
    request<void>(`/v1/ops/deliveries/${delivery.workspace_id}/${delivery.id}/replay`, { method: "POST", body: {} }).then(load, () =>
      setError("That delivery could not be replayed."),
    );
  return (
    <>
      <Problem text={error} />
      <Table head={["Workspace", "Ticket", "Status", "Reason", "Created", ""]} empty={data?.deliveries.length === 0 && "Every notification has been delivered."}>
        {data?.deliveries.map((delivery) => (
          <tr key={delivery.id}>
            <td className={`${cell} font-medium`}>{delivery.workspace}</td>
            <td className={`${cell} font-mono text-xs`}>{delivery.reference}</td>
            <td className={`${cell} ${delivery.status === "failed" ? "font-semibold text-danger" : "text-note-ink"}`}>
              {delivery.status === "failed" ? "Failed" : "Stuck"}
            </td>
            <td className={`${cell} max-w-sm break-words`}>{delivery.error ?? "No attempt recorded yet"}</td>
            <td className={cell}>{timeAgo(delivery.created_at)}</td>
            <td className={`${cell} text-right`}>
              <button className={button} onClick={() => void replay(delivery)}>
                <RotateCw size={14} aria-hidden="true" />
                Replay
              </button>
            </td>
          </tr>
        ))}
      </Table>
    </>
  );
}

function IntegrationsTab() {
  const { data, error } = useOps<{ failures: IntegrationFailure[] }>("/v1/ops/integrations");
  return (
    <>
      <Problem text={error} />
      <Table head={["Workspace", "Application", "Reason", "When"]} empty={data?.failures.length === 0 && "No integration has had a request rejected this week."}>
        {data?.failures.map((failure, index) => (
          <tr key={index}>
            <td className={`${cell} font-medium`}>{failure.workspace}</td>
            <td className={cell}>
              {failure.application} <span className="text-muted">({failure.environment})</span>
            </td>
            <td className={`${cell} max-w-md break-words`}>
              <span className="font-mono text-xs text-muted">{failure.error_code}</span>
              <span className="block">{failure.error_message}</span>
            </td>
            <td className={cell}>{timeAgo(failure.created_at)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

function ActivityTab() {
  const { data, error } = useOps<{ entries: AuditEntry[] }>("/v1/ops/audit");
  return (
    <>
      <Problem text={error} />
      <Table head={["Who", "Action", "Workspace", "Target", "When"]} empty={data?.entries.length === 0 && "Nothing yet."}>
        {data?.entries.map((entry, index) => (
          <tr key={index}>
            <td className={cell}>{entry.by}</td>
            <td className={`${cell} font-medium`}>{entry.action}</td>
            <td className={cell}>{entry.workspace ?? "—"}</td>
            <td className={`${cell} font-mono text-xs`}>{entry.target ?? "—"}</td>
            <td className={cell}>{clockTime(entry.created_at)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
