import { ArrowLeft, Ban, CalendarPlus, ExternalLink, Eye, Flag, KeyRound, LogOut, Plus, Search, ShieldCheck, Trash2, Undo2 } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Loading } from "../components/Loading.tsx";
import { Eyebrow, PageHeading } from "../components/Rail.tsx";
import { ApiError, request } from "../lib/api.ts";
import { clockTime, timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { cell, Problem, Stat, Table, useOps } from "./kit.tsx";

// The site admin's own pages: workspaces, people, money, growth, usage and
// operators. Anything that changes something asks for a reason where one will
// be wanted later, sits behind a button that opens its own page with a way
// back, and is offered only to an operator whose role allows it.

export interface OperatorMe {
  name: string;
  role: string;
  permissions: string[];
  platform_key: boolean;
  two_step: boolean;
}
const may = (me: OperatorMe, permission: string) => me.permissions.includes(permission);
const said = (error: unknown) => toast.error(error instanceof ApiError && error.message ? error.message : "That did not work.");
const CARD = "rounded-3xl border border-line bg-surface shadow-card";

function Back({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className={`${quietButton} -ml-2 mb-3`}>
      <ArrowLeft size={14} aria-hidden="true" />
      {children}
    </button>
  );
}

// ---- Workspaces -----------------------------------------------------------------------------

interface WorkspaceRow {
  id: string;
  slug: string;
  name: string;
  created_at: string;
  demo: boolean;
  suspended_at: string | null;
  suspended_reason: string | null;
  flagged: boolean;
  operator_note: string | null;
  support_access_until: string | null;
  ai_enabled: boolean;
  employee_desk: boolean;
  plan: "none" | "trialing" | "trial_ended" | "active" | "cancelling" | "past_due" | "cancelled";
  trial_ends_at: string | null;
  current_period_end: string | null;
  provider: string | null;
  country: string | null;
  currency: string | null;
  seats: number | null;
  unit_amount: number | null;
  failed_charges: number;
  staff: number;
  tickets: number;
  open_tickets: number;
  tickets_30d: number;
  last_activity: string | null;
}
const PLAN: Record<WorkspaceRow["plan"], { label: string; tone: string }> = {
  none: { label: "No plan record", tone: "bg-sunken text-muted" },
  trialing: { label: "On trial", tone: "bg-primary-soft text-primary-ink" },
  trial_ended: { label: "Trial ended", tone: "bg-note text-note-ink" },
  active: { label: "Paying", tone: "bg-verified-soft text-verified" },
  cancelling: { label: "Paying, will not renew", tone: "bg-note text-note-ink" },
  past_due: { label: "Payment failing", tone: "bg-danger-soft text-danger" },
  cancelled: { label: "Cancelled", tone: "bg-sunken text-muted" },
};
function PlanTag({ plan }: { plan: WorkspaceRow["plan"] }) {
  return <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ${PLAN[plan].tone}`}>{PLAN[plan].label}</span>;
}
const money = (amount: number | null | undefined, currency: string | null | undefined) =>
  amount === null || amount === undefined || !currency ? "–" : new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 0 }).format(amount / 100);

export function WorkspacesPage({ me }: { me: OperatorMe }) {
  const { data, error, load } = useOps<{ workspaces: WorkspaceRow[] }>("/v1/ops/workspaces/all");
  const [openId, setOpenId] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [show, setShow] = useState<"all" | "paying" | "trial" | "trouble">("all");
  if (openId) {
    return (
      <OneWorkspace
        id={openId}
        me={me}
        onBack={() => {
          setOpenId(null);
          void load();
        }}
      />
    );
  }
  const word = find.trim().toLowerCase();
  const rows = (data?.workspaces ?? []).filter(
    (row) =>
      (!word || row.name.toLowerCase().includes(word) || row.slug.includes(word)) &&
      (show === "all" ||
        (show === "paying" && (row.plan === "active" || row.plan === "cancelling")) ||
        (show === "trial" && row.plan === "trialing") ||
        (show === "trouble" && (row.suspended_at !== null || row.flagged || row.plan === "past_due" || row.plan === "trial_ended"))),
  );
  return (
    <>
      <Problem text={error} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <label className="relative min-w-0 flex-1 basis-56">
          <span className="sr-only">Find a workspace</span>
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input className={`${fieldClass} pl-9`} value={find} onChange={(event) => setFind(event.target.value)} placeholder="Name or address" />
        </label>
        <div role="tablist" aria-label="Show" className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", "All"],
              ["paying", "Paying"],
              ["trial", "On trial"],
              ["trouble", "Needs a look"],
            ] as const
          ).map(([value, label]) => (
            <button key={value} role="tab" aria-selected={show === value} onClick={() => setShow(value)} className={`h-9 rounded-full border px-3.5 font-medium ${show === value ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {!data && !error && <Loading />}
      {data && (
        <Table head={["Workspace", "Plan", "People", "Open", "Last 30 days", "Last activity", "Created"]} empty={rows.length === 0 && "No workspace matches."}>
          {rows.map((row) => (
            <tr key={row.id} tabIndex={0} role="link" onClick={() => setOpenId(row.id)} onKeyDown={(event) => event.key === "Enter" && setOpenId(row.id)} className="cursor-pointer hover:bg-canvas focus-visible:bg-canvas">
              <td className={cell}>
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {row.name}
                  {row.demo && <span className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-medium text-muted">Demo</span>}
                  {row.suspended_at && <span className="rounded-md bg-danger px-1.5 py-0.5 text-[11px] font-semibold text-white">Suspended</span>}
                  {row.flagged && <Flag size={13} className="text-note-ink" aria-label="Flagged" />}
                </span>
                <span className="block font-mono text-xs text-muted">{row.slug}</span>
              </td>
              <td className={cell}>
                <PlanTag plan={row.plan} />
                {row.plan === "trialing" && row.trial_ends_at && <span className="mt-1 block text-xs text-muted">until {clockTime(row.trial_ends_at)}</span>}
              </td>
              <td className={`${cell} tabular-nums`}>{row.staff}</td>
              <td className={`${cell} tabular-nums`}>{row.open_tickets}</td>
              <td className={`${cell} tabular-nums`}>{row.tickets_30d}</td>
              <td className={cell}>{row.last_activity ? timeAgo(row.last_activity) : "Never"}</td>
              <td className={cell}>{clockTime(row.created_at)}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

interface WorkspaceDetail {
  workspace: WorkspaceRow;
  people: { id: string; staff_user_id: string; display_name: string; role: string; email: string | null; desks: string[]; active: boolean; last_sign_in_at: string | null }[];
  setup: Record<string, string | number | boolean | null>;
  activity: { action: string; actor_type: string; created_at: string }[];
  support: { id: string; operator_name: string; reason: string; started_at: string; expires_at: string; ended_at: string | null }[];
  operator_actions: { action: string; by: string; created_at: string; data: { reason?: string } }[];
  support_allowed: boolean;
  billing: { billing_email: string | null; provider_url: string | null };
  deletion: { delete_after: string | null; delete_requested_at: string | null; delete_reason: string | null } | null;
}
const SETUP: [string, string][] = [
  ["custom_domain", "Custom domain"],
  ["sending_domain", "Sending address"],
  ["single_sign_on", "Single sign-on"],
  ["directory_sync", "Directory sync"],
  ["slack", "Slack"],
  ["applications", "Applications"],
  ["webhooks", "Webhooks"],
  ["connected_apps", "Apps that post and alert"],
  ["automation_rules", "Automation rules on"],
  ["channels", "Channels"],
  ["published_articles", "Published articles"],
];

type Doing = null | "suspend" | "trial" | "support" | "delete";

function OneWorkspace({ id, me, onBack }: { id: string; me: OperatorMe; onBack: () => void }) {
  const { data, error, load } = useOps<WorkspaceDetail>(`/v1/ops/workspaces/${id}`);
  const [doing, setDoing] = useState<Doing>(null);
  const [note, setNote] = useState<string | null>(null);
  const done = (words: string) => {
    toast.success(words);
    setDoing(null);
    void load();
  };
  const act = (work: Promise<unknown>, words: string) => work.then(() => done(words), said);
  if (error) {
    return (
      <>
        <Back onClick={onBack}>All workspaces</Back>
        <Problem text={error} />
      </>
    );
  }
  if (!data) return <Loading />;
  const { workspace } = data;
  const path = `/v1/ops/workspaces/${id}`;

  if (doing === "suspend") {
    return (
      <ReasonPage
        title={`Suspend ${workspace.name}`}
        about="Its team is signed out at once and cannot use the desk, and nothing new is accepted from its applications. Nothing is deleted, and it can be reinstated. Its administrators will see in their audit log that it was suspended."
        action="Suspend this workspace"
        danger
        onBack={() => setDoing(null)}
        onSubmit={(reason) => act(request<void>(`${path}/suspend`, { method: "POST", body: { reason } }), "Suspended")}
      />
    );
  }
  if (doing === "delete") return <DeletePage workspace={workspace} onBack={() => setDoing(null)} onDone={() => done("Marked for deletion in a week")} />;
  if (doing === "trial") return <TrialPage workspace={workspace} onBack={() => setDoing(null)} onDone={() => done("Trial moved")} />;
  if (doing === "support") {
    return (
      <ReasonPage
        title={`Look inside ${workspace.name}`}
        about={`You will see what one of its administrators sees, read-only, for up to 30 minutes or until ${workspace.support_access_until ? clockTime(workspace.support_access_until) : "its permission ends"}, whichever is sooner. Your name and this reason are shown to the workspace in its own audit log. Private channels and confidential employee requests stay closed.`}
        action="Start, and open the desk"
        onBack={() => setDoing(null)}
        onSubmit={(reason) =>
          request<{ until: string; url: string }>(`${path}/support-access`, { method: "POST", body: { reason, minutes: 30 } }).then((started) => {
            toast.success(`Support access runs until ${clockTime(started.until)}`);
            window.open("/", "_blank", "noopener");
            setDoing(null);
            void load();
          }, said)
        }
      />
    );
  }

  return (
    <>
      <Back onClick={onBack}>All workspaces</Back>
      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-2">
          <PlanTag plan={workspace.plan} />
          {workspace.suspended_at && <span className="rounded-full bg-danger px-2.5 py-1 text-xs font-semibold text-white">Suspended</span>}
          {workspace.flagged && <span className="rounded-full bg-note px-2.5 py-1 text-xs font-medium text-note-ink">Flagged</span>}
          {workspace.demo && <span className="rounded-full bg-sunken px-2.5 py-1 text-xs font-medium text-muted">The public demo</span>}
        </div>
        <h1 className="mt-3 text-[2rem] font-medium leading-tight tracking-[-0.035em]">{workspace.name}</h1>
        <p className="mt-1 text-muted">
          <span className="font-mono text-xs">{workspace.slug}</span> · created {clockTime(workspace.created_at)} · last activity {workspace.last_activity ? timeAgo(workspace.last_activity) : "never"}
        </p>
        {workspace.suspended_at && (
          <p className="mt-4 rounded-2xl bg-danger-soft px-4 py-3 text-danger">
            Suspended {clockTime(workspace.suspended_at)}: {workspace.suspended_reason}
          </p>
        )}
        {data.deletion?.delete_after && (
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-danger/40 bg-danger-soft px-4 py-3 text-danger">
            <p className="min-w-0 flex-1 basis-64">
              <strong className="font-semibold">To be deleted {clockTime(data.deletion.delete_after)}.</strong> Everything in it will be removed and cannot be brought back. Reason given: {data.deletion.delete_reason}
            </p>
            {may(me, "workspaces.manage") && (
              <button type="button" className={darkPill} onClick={() => void act(request<void>(`${path}/delete/cancel`, { method: "POST", body: {} }), "Deletion called off")}>
                Call it off
              </button>
            )}
          </div>
        )}
      </header>

      {!workspace.demo && (
        <div className="mb-8 flex flex-wrap gap-2">
          {may(me, "support.access") && (
            <button type="button" className={pillButton} disabled={!data.support_allowed} title={data.support_allowed ? undefined : "Its administrator has not allowed support access"} onClick={() => setDoing("support")}>
              <Eye size={14} aria-hidden="true" />
              Look inside
            </button>
          )}
          {may(me, "billing.manage") && (workspace.plan === "trialing" || workspace.plan === "trial_ended" || workspace.plan === "none") && (
            <button type="button" className={pillButton} onClick={() => setDoing("trial")}>
              <CalendarPlus size={14} aria-hidden="true" />
              Move the trial's end
            </button>
          )}
          {may(me, "workspaces.manage") && (
            <button type="button" className={pillButton} onClick={() => void act(request<void>(path, { method: "PATCH", body: { flagged: !workspace.flagged } }), workspace.flagged ? "Flag removed" : "Flagged")}>
              <Flag size={14} aria-hidden="true" />
              {workspace.flagged ? "Remove the flag" : "Flag"}
            </button>
          )}
          {may(me, "workspaces.manage") &&
            (workspace.suspended_at ? (
              <button
                type="button"
                className={darkPill}
                onClick={() => {
                  if (window.confirm(`Reinstate ${workspace.name}? Its team can sign in again straight away.`)) void act(request<void>(`${path}/reinstate`, { method: "POST", body: {} }), "Reinstated");
                }}
              >
                <Undo2 size={14} aria-hidden="true" />
                Reinstate
              </button>
            ) : (
              <button type="button" className={`${pillButton} text-danger`} onClick={() => setDoing("suspend")}>
                <Ban size={14} aria-hidden="true" />
                Suspend
              </button>
            ))}
          {may(me, "operators.manage") && workspace.suspended_at && !data.deletion?.delete_after && (
            <button type="button" className={`${quietButton} text-danger`} onClick={() => setDoing("delete")}>
              <Trash2 size={14} aria-hidden="true" />
              Delete this workspace
            </button>
          )}
        </div>
      )}
      {!data.support_allowed && may(me, "support.access") && !workspace.demo && (
        <p className="-mt-5 mb-8 text-xs text-muted">To look inside, ask one of its administrators to turn on Settings, Support access. They choose for how long.</p>
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="People" value={workspace.staff} />
        <Stat label="Open requests" value={workspace.open_tickets} />
        <Stat label="Requests, last 30 days" value={workspace.tickets_30d} />
        <Stat label="Requests, ever" value={workspace.tickets} />
      </div>

      <section className={`${CARD} mt-6 px-6 py-5`}>
        <Eyebrow>Plan</Eyebrow>
        <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-2">
          <Fact label="Stands">{PLAN[workspace.plan].label}</Fact>
          <Fact label="Trial ends">{workspace.trial_ends_at ? clockTime(workspace.trial_ends_at) : "–"}</Fact>
          <Fact label="Seats">{workspace.seats ?? "–"}</Fact>
          <Fact label="Each month">{workspace.seats && workspace.unit_amount ? money(workspace.seats * workspace.unit_amount, workspace.currency) : "–"}</Fact>
          <Fact label="Paid through">{workspace.provider ? `${workspace.provider[0]!.toUpperCase()}${workspace.provider.slice(1)}${workspace.country ? `, ${workspace.country}` : ""}` : "–"}</Fact>
          <Fact label="Paid until">{workspace.current_period_end ? clockTime(workspace.current_period_end) : "–"}</Fact>
          {workspace.failed_charges > 0 && <Fact label="Failed charges">{workspace.failed_charges}</Fact>}
          {data.billing.billing_email && <Fact label="Billing contact">{data.billing.billing_email}</Fact>}
        </dl>
        {(workspace.plan === "active" || workspace.plan === "cancelling" || workspace.plan === "past_due") && (
          <div className="mt-4 border-t border-line pt-4">
            <p className="text-muted">
              Changing what a paying workspace pays for, or refunding a charge, is done with the payment provider, which holds the card. What is changed there shows here within a minute.
            </p>
            {data.billing.provider_url ? (
              <a href={data.billing.provider_url} target="_blank" rel="noreferrer noopener" className={`${pillButton} mt-3`}>
                <ExternalLink size={14} aria-hidden="true" />
                Open this customer at {workspace.provider === "stripe" ? "Stripe" : "Paystack"}
              </a>
            ) : (
              <p className="mt-2 text-xs text-muted">No customer record at the provider is on file for this workspace.</p>
            )}
          </div>
        )}
      </section>

      <section className="mt-8">
        <h2 className="mb-3 text-lg font-medium tracking-tight">People</h2>
        <Table head={["Name", "Email", "Role", "Desks", "Last signed in"]} empty={data.people.length === 0 && "Nobody."}>
          {data.people.map((person) => (
            <tr key={person.id} className={person.active ? "" : "text-muted"}>
              <td className={`${cell} font-medium`}>
                {person.display_name}
                {!person.active && <span className="ml-2 text-xs font-normal">removed</span>}
              </td>
              <td className={cell}>{person.email ?? "–"}</td>
              <td className={`${cell} capitalize`}>{person.role === "admin" ? "Administrator" : "Agent"}</td>
              <td className={`${cell} capitalize`}>{person.desks.join(", ")}</td>
              <td className={cell}>{person.last_sign_in_at ? timeAgo(person.last_sign_in_at) : "Never"}</td>
            </tr>
          ))}
        </Table>
      </section>

      <section className={`${CARD} mt-8 px-6 py-5`}>
        <Eyebrow>What it has set up</Eyebrow>
        <dl className="mt-3 grid gap-x-8 gap-y-2 sm:grid-cols-2">
          <Fact label="Employee desk">{workspace.employee_desk ? "On" : "Off"}</Fact>
          <Fact label="AI assistance">{workspace.ai_enabled ? "On" : "Off"}</Fact>
          {SETUP.map(([key, label]) => {
            const value = data.setup[key];
            return (
              <Fact key={key} label={label}>
                {value === true ? "Yes" : value === false || value === null || value === 0 ? "–" : String(value)}
              </Fact>
            );
          })}
        </dl>
      </section>

      <section className={`${CARD} mt-8 px-6 py-5`}>
        <Eyebrow>Operators' note</Eyebrow>
        <p className="mt-1 text-xs text-muted">For operators only. The workspace never sees it.</p>
        {note === null ? (
          <>
            <p className="mt-3 whitespace-pre-line">{workspace.operator_note ?? <span className="text-muted">Nothing noted.</span>}</p>
            {may(me, "workspaces.manage") && (
              <button type="button" className={`${pillButton} mt-3`} onClick={() => setNote(workspace.operator_note ?? "")}>
                {workspace.operator_note ? "Change the note" : "Add a note"}
              </button>
            )}
          </>
        ) : (
          <form
            className="mt-3"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              void request<void>(path, { method: "PATCH", body: { note: note.trim() || null } }).then(() => {
                setNote(null);
                done("Note saved");
              }, said);
            }}
          >
            <textarea className="w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed" rows={4} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} autoFocus aria-label="Operators' note" />
            <div className="mt-2 flex gap-2">
              <button type="submit" className={primaryPill}>
                Save
              </button>
              <button type="button" className={pillButton} onClick={() => setNote(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="mt-8">
        <h2 className="mb-1 text-lg font-medium tracking-tight">Support access</h2>
        <p className="mb-3 text-muted">
          {data.support_allowed ? `Allowed by the workspace until ${clockTime(workspace.support_access_until!)}.` : "Not allowed by the workspace at present."} Every look is listed here and in the workspace's own audit log.
        </p>
        <Table head={["Who", "Why", "Started", "Ended"]} empty={data.support.length === 0 && "Nobody has looked inside this workspace."}>
          {data.support.map((entry) => (
            <tr key={entry.id}>
              <td className={`${cell} font-medium`}>{entry.operator_name}</td>
              <td className={`${cell} max-w-md`}>{entry.reason}</td>
              <td className={cell}>{clockTime(entry.started_at)}</td>
              <td className={cell}>
                {entry.ended_at ? (
                  clockTime(entry.ended_at)
                ) : new Date(entry.expires_at) > new Date() ? (
                  <button type="button" className={pillButton} onClick={() => void act(request(`${path}/support-access/end`, { method: "POST", body: {} }), "Ended")}>
                    End now
                  </button>
                ) : (
                  `Ran out ${clockTime(entry.expires_at)}`
                )}
              </td>
            </tr>
          ))}
        </Table>
      </section>

      <section className="mt-8">
        <h2 className="mb-3 text-lg font-medium tracking-tight">What operators have done to it</h2>
        <Table head={["Who", "Action", "Reason", "When"]} empty={data.operator_actions.length === 0 && "Nothing."}>
          {data.operator_actions.map((entry, index) => (
            <tr key={index}>
              <td className={cell}>{entry.by}</td>
              <td className={`${cell} font-medium`}>{entry.action}</td>
              <td className={`${cell} max-w-md`}>{entry.data?.reason ?? "–"}</td>
              <td className={cell}>{clockTime(entry.created_at)}</td>
            </tr>
          ))}
        </Table>
      </section>

      <section className="mt-8">
        <h2 className="mb-1 text-lg font-medium tracking-tight">Recent activity in the workspace</h2>
        <p className="mb-3 text-muted">The names of the last things recorded in its audit log. No titles, no text.</p>
        <Table head={["Action", "By", "When"]} empty={data.activity.length === 0 && "Nothing recorded."}>
          {data.activity.map((entry, index) => (
            <tr key={index}>
              <td className={`${cell} font-mono text-xs`}>{entry.action}</td>
              <td className={`${cell} capitalize`}>{entry.actor_type}</td>
              <td className={cell}>{timeAgo(entry.created_at)}</td>
            </tr>
          ))}
        </Table>
      </section>
    </>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-1.5 last:border-0">
      <dt className="text-muted">{label}</dt>
      <dd className="text-right font-medium">{children}</dd>
    </div>
  );
}

/** A page that asks why before something is done: the reason is kept beside what was done. */
function ReasonPage(props: { title: string; about: string; action: string; danger?: boolean; onBack: () => void; onSubmit: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Back onClick={props.onBack}>Back to the workspace</Back>
      <PageHeading trail="Site admin" title={props.title}>
        {props.about}
      </PageHeading>
      <form
        className={`${CARD} max-w-xl px-6 py-6`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setBusy(true);
          void props.onSubmit(reason.trim()).finally(() => setBusy(false));
        }}
      >
        <label className="block font-medium">
          Why
          <textarea className="mt-2 w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed" rows={3} minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} required autoFocus />
          <span className="mt-1.5 block text-xs font-normal text-muted">Kept with your name. Other operators will read it when they wonder what happened.</span>
        </label>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || reason.trim().length < 5} className={props.danger ? darkPill : primaryPill}>
            {props.action}
          </button>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

/** Marking a workspace for deletion: its address must be typed, and it waits a week. */
function DeletePage({ workspace, onBack, onDone }: { workspace: WorkspaceRow; onBack: () => void; onDone: () => void }) {
  const [typed, setTyped] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const matches = typed.trim().toLowerCase() === workspace.slug;
  return (
    <>
      <Back onClick={onBack}>Back to the workspace</Back>
      <PageHeading trail="Site admin" title={`Delete ${workspace.name}`}>
        This removes the workspace and everything in it: its {workspace.tickets.toLocaleString()} requests, its people, files, articles and settings. It cannot be undone. Nothing happens for seven days, and until then anyone who manages
        workspaces can call it off, or reinstate the workspace, which calls it off too.
      </PageHeading>
      <form
        className={`${CARD} max-w-xl px-6 py-6`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setBusy(true);
          request(`/v1/ops/workspaces/${workspace.id}/delete`, { method: "POST", body: { reason: reason.trim(), confirm_slug: typed.trim() } }).then(onDone, (error: unknown) => {
            setBusy(false);
            said(error);
          });
        }}
      >
        <label className="block font-medium">
          Why
          <textarea className="mt-2 w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed" rows={3} minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} required autoFocus />
        </label>
        <label className="mt-5 block font-medium">
          Type its address, <code className="font-mono text-[13px]">{workspace.slug}</code>, to confirm
          <input className={`${fieldClass} mt-2 font-mono text-[13px]`} value={typed} onChange={(event) => setTyped(event.target.value)} autoComplete="off" required />
        </label>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || !matches || reason.trim().length < 5} className={darkPill}>
            Delete it in seven days
          </button>
          <button type="button" className={pillButton} onClick={onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

function TrialPage({ workspace, onBack, onDone }: { workspace: WorkspaceRow; onBack: () => void; onDone: () => void }) {
  const start = workspace.trial_ends_at && new Date(workspace.trial_ends_at) > new Date() ? new Date(workspace.trial_ends_at) : new Date();
  const [date, setDate] = useState(new Date(start.getTime() + 14 * 86_400_000).toISOString().slice(0, 10));
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Back onClick={onBack}>Back to the workspace</Back>
      <PageHeading trail="Site admin" title={`Move the end of ${workspace.name}'s trial`}>
        {workspace.trial_ends_at ? `It ${new Date(workspace.trial_ends_at) > new Date() ? "ends" : "ended"} ${clockTime(workspace.trial_ends_at)}.` : "It has no trial on record; this starts one."} While a trial runs the desk works in full. A workspace
        that is paying is not affected by this.
      </PageHeading>
      <form
        className={`${CARD} max-w-xl px-6 py-6`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setBusy(true);
          request<void>(`/v1/ops/workspaces/${workspace.id}/trial`, { method: "POST", body: { ends_at: new Date(`${date}T23:59:00`).toISOString(), reason: reason.trim() } }).then(onDone, (error: unknown) => {
            setBusy(false);
            said(error);
          });
        }}
      >
        <label className="block font-medium">
          The trial ends at the end of
          <input type="date" className={`${fieldClass} mt-2 max-w-52`} value={date} onChange={(event) => setDate(event.target.value)} required />
        </label>
        <label className="mt-5 block font-medium">
          Why
          <textarea className="mt-2 w-full resize-y rounded-xl border border-line bg-surface px-3 py-2.5 leading-relaxed" rows={3} minLength={5} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Pilot runs to the end of the quarter" required />
        </label>
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="submit" disabled={busy || reason.trim().length < 5} className={primaryPill}>
            Move it
          </button>
          <button type="button" className={pillButton} onClick={onBack}>
            Cancel
          </button>
        </div>
      </form>
    </>
  );
}

// ---- People ---------------------------------------------------------------------------------

interface Person {
  staff_user_id: string;
  email: string;
  created_at: string;
  memberships: { workspace_id: string; workspace: string; slug: string; name: string; role: string; active: boolean }[];
  active_sessions: number;
  last_session_at: string | null;
}

export function PeoplePage({ me }: { me: OperatorMe }) {
  const [text, setText] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  const [ending, setEnding] = useState<Person | null>(null);
  const q = text.trim();
  const search = useCallback(() => {
    if (q.length < 2) return setPeople(null);
    void request<{ people: Person[] }>(`/v1/ops/people?q=${encodeURIComponent(q)}`).then((result) => setPeople(result.people), said);
  }, [q]);
  useEffect(() => {
    const timer = window.setTimeout(search, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  if (ending) {
    return (
      <ReasonPage
        title={`Sign ${ending.email} out everywhere`}
        about={`Every session this person has, in every workspace, ends now (${ending.active_sessions} open). They can sign in again with their password: this does not lock the account, it only ends what is open, as you would for a lost laptop.`}
        action="End their sessions"
        onBack={() => setEnding(null)}
        onSubmit={(reason) =>
          request<{ ended: number }>(`/v1/ops/people/${ending.staff_user_id}/end-sessions`, { method: "POST", body: { reason } }).then((result) => {
            toast.success(`${result.ended} session${result.ended === 1 ? "" : "s"} ended`);
            setEnding(null);
            search();
          }, said)
        }
      />
    );
  }
  return (
    <>
      <label className="relative mb-5 block max-w-xl">
        <span className="sr-only">Find a person</span>
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
        <input className={`${fieldClass} pl-9`} value={text} onChange={(event) => setText(event.target.value)} placeholder="Part of an email address or a name" autoFocus />
      </label>
      {q.length < 2 && <p className="text-muted">Type at least two letters. This finds people who work in a workspace, never their customers.</p>}
      {q.length >= 2 && people === null && <Loading label="Looking" />}
      {people !== null && (
        <Table head={["Person", "Workspaces", "Sessions open", "Last signed in", ""]} empty={people.length === 0 && "Nobody matches."}>
          {people.map((person) => (
            <tr key={person.staff_user_id}>
              <td className={cell}>
                <span className="font-medium">{person.email}</span>
                <span className="block text-xs text-muted">since {clockTime(person.created_at)}</span>
              </td>
              <td className={cell}>
                {person.memberships.map((membership) => (
                  <span key={membership.workspace_id} className={`block ${membership.active ? "" : "text-muted line-through"}`}>
                    {membership.workspace} <span className="text-xs text-muted">· {membership.name}, {membership.role === "admin" ? "administrator" : "agent"}</span>
                  </span>
                ))}
              </td>
              <td className={`${cell} tabular-nums`}>{person.active_sessions}</td>
              <td className={cell}>{person.last_session_at ? timeAgo(person.last_session_at) : "Never"}</td>
              <td className={`${cell} text-right`}>
                {may(me, "people.manage") && person.active_sessions > 0 && (
                  <button type="button" className={pillButton} onClick={() => setEnding(person)}>
                    <LogOut size={14} aria-hidden="true" />
                    Sign out everywhere
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

// ---- Money ----------------------------------------------------------------------------------

interface Money {
  by_currency: { currency: string; subscriptions: number; seats: number; monthly: number; cancelling: number }[];
  states: Record<"trialing" | "trial_ended" | "active" | "past_due" | "cancelled", number>;
  needs_attention: { id: string; name: string; slug: string; why: "past_due" | "cancelling" | "trial_ending"; failed_charges: number; at: string | null; currency: string | null; seats: number | null; unit_amount: number | null }[];
  events: { provider: string; type: string; received_at: string }[];
}
const WHY = { past_due: "Payment is failing", cancelling: "Will not renew", trial_ending: "Trial ends within a week" };

export function MoneyPage() {
  const { data, error } = useOps<Money>("/v1/ops/money");
  return (
    <>
      <Problem text={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="mb-3">
            <Eyebrow>Paid for each month</Eyebrow>
          </div>
          {data.by_currency.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-line-strong px-5 py-10 text-center text-muted">No workspace is paying yet.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {data.by_currency.map((entry) => (
                <div key={entry.currency} className="rounded-2xl border border-line p-5">
                  <p className="text-muted">In {entry.currency}</p>
                  <p className="mt-3 text-[2.25rem] font-medium leading-none tabular-nums tracking-[-0.04em]">{money(entry.monthly, entry.currency)}</p>
                  <p className="mt-3 text-xs text-muted">
                    {entry.subscriptions} subscription{entry.subscriptions === 1 ? "" : "s"}, {entry.seats} seat{entry.seats === 1 ? "" : "s"}
                    {entry.cancelling > 0 ? `, ${entry.cancelling} will not renew` : ""}
                  </p>
                </div>
              ))}
            </div>
          )}
          <p className="mt-2 text-xs text-muted">Seats times the price of a seat, for subscriptions that are active now. Currencies are not added together.</p>

          <div className="mb-3 mt-10">
            <Eyebrow>Where workspaces stand</Eyebrow>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Stat label="On trial" value={data.states.trialing} />
            <Stat label="Paying" value={data.states.active} />
            <Stat label="Payment failing" value={data.states.past_due} bad />
            <Stat label="Trial ended, no plan" value={data.states.trial_ended} />
            <Stat label="Cancelled" value={data.states.cancelled} />
          </div>

          <h2 className="mb-3 mt-10 text-lg font-medium tracking-tight">Needs attention</h2>
          <Table head={["Workspace", "Why", "Worth each month", "When"]} empty={data.needs_attention.length === 0 && "Nothing about money needs attention."}>
            {data.needs_attention.map((entry, index) => (
              <tr key={index}>
                <td className={cell}>
                  <span className="font-medium">{entry.name}</span>
                  <span className="block font-mono text-xs text-muted">{entry.slug}</span>
                </td>
                <td className={`${cell} ${entry.why === "past_due" ? "font-semibold text-danger" : ""}`}>
                  {WHY[entry.why]}
                  {entry.failed_charges > 0 ? ` (${entry.failed_charges} failed)` : ""}
                </td>
                <td className={`${cell} tabular-nums`}>{entry.seats && entry.unit_amount ? money(entry.seats * entry.unit_amount, entry.currency) : "–"}</td>
                <td className={cell}>{entry.at ? clockTime(entry.at) : "–"}</td>
              </tr>
            ))}
          </Table>

          <h2 className="mb-3 mt-10 text-lg font-medium tracking-tight">Latest from the payment providers</h2>
          <Table head={["Provider", "Event", "Received"]} empty={data.events.length === 0 && "No payment events yet."}>
            {data.events.map((event, index) => (
              <tr key={index}>
                <td className={`${cell} capitalize`}>{event.provider}</td>
                <td className={`${cell} font-mono text-xs`}>{event.type}</td>
                <td className={cell}>{timeAgo(event.received_at)}</td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </>
  );
}

// ---- Growth ---------------------------------------------------------------------------------

interface Growth {
  days: { day: string; started: number; finished: number; workspaces: number }[];
  trials: { running: number; converted: number; lapsed: number };
  busiest: { id: string; name: string; slug: string; requests_7d: number }[];
  quiet: { id: string; name: string; slug: string; created_at: string; last_request_at: string | null }[];
  blocked: { total: number; hidden_field: number; too_fast: number; domains: { email_domain: string; times: number; last_at: string }[] };
}

type Measure = "workspaces" | "finished" | "started";
const MEASURE: Record<Measure, string> = { workspaces: "Workspaces created", finished: "Registrations finished", started: "Registrations started" };

/** A round number at or above the largest value, for the top of the axis. */
function ceiling(value: number): number {
  if (value <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 10].map((step) => step * magnitude).find((step) => step >= value) ?? value;
}

/**
 * One number a day, as columns. One series, so no legend: the heading says
 * what is plotted. Pointing at a day, or reaching it with the keyboard, shows
 * its date and value; the table under the chart holds every number.
 */
function DayColumns({ days, measure }: { days: Growth["days"]; measure: Measure }) {
  const [at, setAt] = useState<number | null>(null);
  const values = days.map((day) => Number(day[measure]));
  const top = ceiling(Math.max(...values, 0));
  const most = Math.max(...values);
  const label = (iso: string, long = false) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, long ? { weekday: "long", day: "numeric", month: "long" } : { day: "numeric", month: "short" });
  const shown = at === null ? null : days[at]!;
  return (
    <figure className="rounded-2xl border border-line px-5 pb-4 pt-5">
      <figcaption className="mb-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="font-medium">{MEASURE[measure]}, by day</span>
        <span className="h-5 text-muted" aria-live="polite">
          {shown ? (
            <>
              {label(shown.day, true)}: <strong className="font-semibold text-ink">{Number(shown[measure])}</strong>
            </>
          ) : (
            "Point at a day for its number"
          )}
        </span>
      </figcaption>
      <div className="flex gap-3">
        <div className="flex h-44 w-6 shrink-0 flex-col justify-between text-right text-[11px] tabular-nums text-muted" aria-hidden="true">
          <span>{top}</span>
          <span>{top / 2}</span>
          <span>0</span>
        </div>
        <div className="relative h-44 min-w-0 flex-1">
          {[0, 50, 100].map((line) => (
            <span key={line} className="absolute inset-x-0 h-px bg-line" style={{ top: `${line}%` }} aria-hidden="true" />
          ))}
          <div className="absolute inset-0 flex items-end" role="list" aria-label={`${MEASURE[measure]} on each of the last ${days.length} days`}>
            {days.map((day, index) => {
              const value = values[index]!;
              return (
                <div
                  key={day.day}
                  role="listitem"
                  tabIndex={0}
                  aria-label={`${label(day.day, true)}: ${value}`}
                  onMouseEnter={() => setAt(index)}
                  onMouseLeave={() => setAt(null)}
                  onFocus={() => setAt(index)}
                  onBlur={() => setAt(null)}
                  className={`relative flex h-full min-w-0 flex-1 items-end justify-center outline-none ${at === index ? "bg-canvas" : ""}`}
                >
                  {/* The largest day carries its number; the rest are on the axis, in the line above, and in the table. */}
                  {value === most && most > 0 && values.indexOf(most) === index && <span className="absolute text-[11px] font-semibold tabular-nums text-ink" style={{ bottom: `calc(${(value / top) * 100}% + 3px)` }}>{value}</span>}
                  <span className="w-full max-w-6 rounded-t-[4px] bg-[#674394]" style={{ height: `${(value / top) * 100}%`, minHeight: value > 0 ? 2 : 0, marginInline: 1 }} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="ml-9 mt-1.5 flex justify-between text-[11px] text-muted" aria-hidden="true">
        <span>{label(days[0]!.day)}</span>
        <span>{label(days[Math.floor(days.length / 2)]!.day)}</span>
        <span>{label(days.at(-1)!.day)}</span>
      </div>
    </figure>
  );
}

export function GrowthPage() {
  const [days, setDays] = useState(30);
  const [measure, setMeasure] = useState<Measure>("workspaces");
  const { data, error } = useOps<Growth>(`/v1/ops/growth?days=${days}`);
  const total = (key: "started" | "finished" | "workspaces") => data?.days.reduce((sum, day) => sum + Number(day[key]), 0) ?? 0;
  const decided = data ? data.trials.converted + data.trials.lapsed : 0;
  return (
    <>
      <Problem text={error} />
      <div role="tablist" aria-label="Period" className="mb-5 flex gap-1.5">
        {[7, 30, 90].map((option) => (
          <button key={option} role="tab" aria-selected={days === option} onClick={() => setDays(option)} className={`h-9 rounded-full border px-3.5 font-medium ${days === option ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
            {option} days
          </button>
        ))}
      </div>
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Registrations started" value={total("started")} />
            <Stat label="Registrations finished" value={total("finished")} />
            <Stat label="Workspaces created" value={total("workspaces")} />
            <Stat label="Of trials that ended, became paying" value={decided === 0 ? "–" : `${Math.round((data.trials.converted / decided) * 100)}%`} />
          </div>
          <p className="mt-2 text-xs text-muted">
            Trials, over all time: {data.trials.running} running, {data.trials.converted} became paying, {data.trials.lapsed} lapsed or cancelled.
          </p>

          <div className="mb-3 mt-10 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-medium tracking-tight">Over the period</h2>
            <div role="tablist" aria-label="What to chart" className="flex flex-wrap gap-1.5">
              {(Object.keys(MEASURE) as Measure[]).map((option) => (
                <button key={option} role="tab" aria-selected={measure === option} onClick={() => setMeasure(option)} className={`h-8 rounded-full border px-3 text-xs font-medium ${measure === option ? "border-ink bg-ink text-white" : "border-line-strong"}`}>
                  {MEASURE[option]}
                </button>
              ))}
            </div>
          </div>
          <DayColumns days={data.days} measure={measure} />

          <h2 className="mb-3 mt-10 text-lg font-medium tracking-tight">Registrations turned away as scripts</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={`Turned away, ${days} days`} value={data.blocked.total} />
            <Stat label="Filled the hidden field" value={data.blocked.hidden_field} />
            <Stat label="Sent faster than a person could" value={data.blocked.too_fast} />
          </div>
          {data.blocked.domains.length > 0 && (
            <div className="mt-3">
              <Table head={["Email domain", "Times", "Last"]} empty={false}>
                {data.blocked.domains.map((entry) => (
                  <tr key={entry.email_domain}>
                    <td className={`${cell} font-mono text-xs`}>{entry.email_domain}</td>
                    <td className={`${cell} tabular-nums`}>{entry.times}</td>
                    <td className={cell}>{timeAgo(entry.last_at)}</td>
                  </tr>
                ))}
              </Table>
            </div>
          )}
          <p className="mt-2 text-xs text-muted">They are told what a person would be told, and nothing is created. Only the reason, the time and the email's domain are kept.</p>

          <h2 className="mb-3 mt-10 text-lg font-medium tracking-tight">Day by day</h2>
          <Table head={["Day", "Registrations started", "Finished", "Workspaces created"]} empty={false}>
            {[...data.days]
              .reverse()
              .filter((day) => days <= 30 || day.started + day.finished + day.workspaces > 0)
              .map((day) => (
                <tr key={day.day} className={day.started + day.finished + day.workspaces === 0 ? "text-muted" : ""}>
                  <td className={cell}>{new Date(`${day.day}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</td>
                  <td className={`${cell} tabular-nums`}>{day.started}</td>
                  <td className={`${cell} tabular-nums`}>{day.finished}</td>
                  <td className={`${cell} tabular-nums`}>{day.workspaces}</td>
                </tr>
              ))}
          </Table>
          {days > 30 && <p className="mt-2 text-xs text-muted">Days on which nothing happened are left out.</p>}

          <div className="mt-10 grid gap-8 lg:grid-cols-2">
            <section>
              <h2 className="mb-3 text-lg font-medium tracking-tight">Busiest this week</h2>
              <Table head={["Workspace", "New requests, 7 days"]} empty={data.busiest.length === 0 && "No requests this week."}>
                {data.busiest.map((entry) => (
                  <tr key={entry.id}>
                    <td className={`${cell} font-medium`}>{entry.name}</td>
                    <td className={`${cell} tabular-nums`}>{entry.requests_7d}</td>
                  </tr>
                ))}
              </Table>
            </section>
            <section>
              <h2 className="mb-3 text-lg font-medium tracking-tight">Gone quiet</h2>
              <Table head={["Workspace", "Last request"]} empty={data.quiet.length === 0 && "Every workspace has had a request this month."}>
                {data.quiet.map((entry) => (
                  <tr key={entry.id}>
                    <td className={`${cell} font-medium`}>{entry.name}</td>
                    <td className={cell}>{entry.last_request_at ? timeAgo(entry.last_request_at) : "Never had one"}</td>
                  </tr>
                ))}
              </Table>
              <p className="mt-2 text-xs text-muted">More than a week old, with no request in thirty days.</p>
            </section>
          </div>
        </>
      )}
    </>
  );
}

// ---- Usage ----------------------------------------------------------------------------------

interface Usage {
  id: string;
  name: string;
  slug: string;
  ai_calls: number;
  ai_input_tokens: string;
  ai_output_tokens: string;
  apps: number;
  alerts_firing: number;
  app_requests_rejected: number;
  slack_connected: boolean;
  slack_failed: number;
  stored_bytes: string;
}
const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : bytes > 0 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : "–");

export function UsagePage() {
  const { data, error } = useOps<{ workspaces: Usage[] }>("/v1/ops/usage");
  const rows = data?.workspaces ?? [];
  const sum = (pick: (row: Usage) => number) => rows.reduce((total, row) => total + pick(row), 0);
  return (
    <>
      <Problem text={error} />
      {!data && !error && <Loading />}
      {data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="AI calls, 30 days" value={sum((row) => row.ai_calls)} />
            <Stat label="AI tokens, 30 days" value={sum((row) => Number(row.ai_input_tokens) + Number(row.ai_output_tokens))} />
            <Stat label="Alerts firing now" value={sum((row) => row.alerts_firing)} />
            <Stat label="Slack messages failed, 7 days" value={sum((row) => row.slack_failed)} bad />
          </div>
          <div className="mt-8">
            <Table head={["Workspace", "AI calls", "AI tokens in / out", "Apps", "Alerts firing", "App requests rejected", "Slack", "Files stored"]} empty={rows.length === 0 && "No workspaces."}>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td className={cell}>
                    <span className="font-medium">{row.name}</span>
                    <span className="block font-mono text-xs text-muted">{row.slug}</span>
                  </td>
                  <td className={`${cell} tabular-nums`}>{row.ai_calls || "–"}</td>
                  <td className={`${cell} tabular-nums`}>{row.ai_calls ? `${Number(row.ai_input_tokens).toLocaleString()} / ${Number(row.ai_output_tokens).toLocaleString()}` : "–"}</td>
                  <td className={`${cell} tabular-nums`}>{row.apps || "–"}</td>
                  <td className={`${cell} tabular-nums`}>{row.alerts_firing || "–"}</td>
                  <td className={`${cell} tabular-nums ${row.app_requests_rejected > 0 ? "font-semibold text-danger" : ""}`}>{row.app_requests_rejected || "–"}</td>
                  <td className={cell}>{row.slack_connected ? (row.slack_failed > 0 ? <span className="font-semibold text-danger">{row.slack_failed} failed</span> : "Connected") : "–"}</td>
                  <td className={`${cell} tabular-nums`}>{size(Number(row.stored_bytes))}</td>
                </tr>
              ))}
            </Table>
          </div>
          <p className="mt-2 text-xs text-muted">AI over thirty days, rejections and Slack failures over seven. Most AI use first. The demo is left out.</p>
        </>
      )}
    </>
  );
}

// ---- Operators ------------------------------------------------------------------------------

interface Operator {
  id: string;
  email: string;
  display_name: string;
  role: string;
  created_at: string;
  active: boolean;
  last_sign_in_at: string | null;
  two_step: boolean;
}
const ROLE_SAYS: Record<string, string> = {
  owner: "Everything, including other operators",
  admin: "Workspaces, people, trials and money. Not other operators",
  support: "Look, un-stick, end sessions, and look inside a workspace that allows it",
  finance: "Money and trials",
  readonly: "Look, and change nothing",
};

export function OperatorsPage({ me }: { me: OperatorMe }) {
  const { data, error, load } = useOps<{ operators: Operator[]; roles: string[] }>("/v1/ops/operators");
  const [editing, setEditing] = useState<Operator | "new" | null>(null);
  const [settingUp, setSettingUp] = useState(false);
  const [twoStep, setTwoStep] = useState(me.two_step);
  const canManage = may(me, "operators.manage");
  if (settingUp) {
    return (
      <TwoStepSetup
        onBack={() => setSettingUp(false)}
        onDone={() => {
          setTwoStep(true);
          void load();
        }}
      />
    );
  }
  if (editing && data) {
    return (
      <OperatorForm
        operator={editing === "new" ? null : editing}
        roles={data.roles}
        onBack={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          void load();
        }}
      />
    );
  }
  return (
    <>
      <Problem text={error} />
      {me.platform_key && (
        <p className="mb-5 rounded-2xl border border-note-line bg-note px-4 py-3 text-note-ink">
          You are signed in with the shared platform key, so what you do is recorded as done by nobody in particular. Add an operator for each person, then sign in as yourself. Keep the key for getting back in if every account is lost.
        </p>
      )}
      {!me.platform_key && (
        <section className={`${CARD} mb-6 flex flex-wrap items-center gap-4 px-6 py-5`}>
          <span className={`grid size-11 shrink-0 place-items-center rounded-2xl ${twoStep ? "bg-verified-soft text-verified" : "bg-note text-note-ink"}`}>
            <KeyRound size={20} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <h2 className="text-lg font-medium tracking-tight">{twoStep ? "Your two-step sign-in is on" : "Your account has only a password"}</h2>
            <p className="mt-0.5 text-muted">
              {twoStep ? "Signing in asks for a code from your authenticator app as well as your password." : "An operator can suspend any workspace. Add a second step, so a stolen password is not enough to sign in as you."}
            </p>
          </div>
          {twoStep ? (
            <button
              type="button"
              className={quietButton}
              onClick={() => {
                const password = window.prompt("To turn two-step sign-in off, enter your password.");
                if (!password) return;
                void request<void>("/v1/ops/me/two-step/off", { method: "POST", body: { password } }).then(() => {
                  setTwoStep(false);
                  toast.success("Two-step sign-in is off");
                  void load();
                }, said);
              }}
            >
              Turn it off
            </button>
          ) : (
            <button type="button" className={primaryPill} onClick={() => setSettingUp(true)}>
              Set up two-step sign-in
            </button>
          )}
        </section>
      )}
      {canManage && (
        <button type="button" className={`${primaryPill} mb-5`} onClick={() => setEditing("new")}>
          <Plus size={15} aria-hidden="true" />
          Add an operator
        </button>
      )}
      {!data && !error && <Loading />}
      {data && (
        <Table head={["Operator", "Role", "Two-step", "Last signed in", ""]} empty={data.operators.length === 0 && "No named operators yet. Everyone is using the shared key."}>
          {data.operators.map((operator) => (
            <tr key={operator.id} className={operator.active ? "" : "text-muted"}>
              <td className={cell}>
                <span className="font-medium">{operator.display_name}</span>
                {!operator.active && <span className="ml-2 text-xs">turned off</span>}
                <span className="block text-xs text-muted">{operator.email}</span>
              </td>
              <td className={cell}>
                <span className="font-medium capitalize">{operator.role === "readonly" ? "Read-only" : operator.role}</span>
                <span className="block text-xs text-muted">{ROLE_SAYS[operator.role]}</span>
              </td>
              <td className={`${cell} ${operator.two_step ? "" : "text-note-ink"}`}>{operator.two_step ? "On" : "Password only"}</td>
              <td className={cell}>{operator.last_sign_in_at ? timeAgo(operator.last_sign_in_at) : "Never"}</td>
              <td className={`${cell} text-right`}>
                {canManage && (
                  <button type="button" className={pillButton} onClick={() => setEditing(operator)}>
                    Change
                  </button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

function OperatorForm({ operator, roles, onBack, onSaved }: { operator: Operator | null; roles: string[]; onBack: () => void; onSaved: () => void }) {
  const [name, setName] = useState(operator?.display_name ?? "");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState(operator?.role ?? "support");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const save = (work: Promise<unknown>, words: string) => {
    setBusy(true);
    work.then(
      () => {
        toast.success(words);
        onSaved();
      },
      (error: unknown) => {
        setBusy(false);
        said(error);
      },
    );
  };
  return (
    <>
      <Back onClick={onBack}>All operators</Back>
      <PageHeading trail="Site admin" title={operator ? `Change ${operator.display_name}` : "Add an operator"}>
        {operator ? "A new password, or turning the account off, ends this operator's open sessions at once." : "Give the password to them yourself, somewhere safe. They sign in at this address with their email and that password."}
      </PageHeading>
      <form
        className={`${CARD} max-w-xl px-6 py-6`}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (operator) save(request<void>(`/v1/ops/operators/${operator.id}`, { method: "PATCH", body: { display_name: name.trim(), role, ...(password ? { password } : {}) } }), "Saved");
          else save(request("/v1/ops/operators", { method: "POST", body: { email: email.trim(), display_name: name.trim(), role, password } }), "Operator added");
        }}
      >
        <label className="block font-medium">
          Name
          <input className={`${fieldClass} mt-2`} value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required autoFocus />
        </label>
        {!operator && (
          <label className="mt-5 block font-medium">
            Email
            <input type="email" className={`${fieldClass} mt-2`} value={email} onChange={(event) => setEmail(event.target.value)} required />
          </label>
        )}
        <fieldset className="mt-5">
          <legend className="font-medium">Role</legend>
          <div className="mt-2 space-y-1.5">
            {roles.map((option) => (
              <label key={option} className={`flex cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-2.5 ${role === option ? "border-ink bg-canvas" : "border-line"}`}>
                <input type="radio" name="role" className="mt-1" checked={role === option} onChange={() => setRole(option)} />
                <span>
                  <span className="block font-medium capitalize">{option === "readonly" ? "Read-only" : option}</span>
                  <span className="block text-muted">{ROLE_SAYS[option]}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="mt-5 block font-medium">
          {operator ? "New password" : "Password"} {operator && <span className="font-normal text-muted">(leave empty to keep the one they have)</span>}
          <input type="password" autoComplete="new-password" className={`${fieldClass} mt-2`} value={password} onChange={(event) => setPassword(event.target.value)} minLength={12} required={!operator} />
          <span className="mt-1.5 block text-xs font-normal text-muted">At least 12 characters.</span>
        </label>
        <div className="mt-6 flex flex-wrap items-center gap-2">
          <button type="submit" disabled={busy} className={primaryPill}>
            {operator ? "Save" : "Add operator"}
          </button>
          <button type="button" className={pillButton} onClick={onBack}>
            Cancel
          </button>
          {operator && (
            <button
              type="button"
              className={`${quietButton} ml-auto`}
              disabled={busy}
              onClick={() => {
                if (!operator.active || window.confirm(`Turn off ${operator.display_name}'s account? They are signed out at once and cannot sign in.`)) {
                  save(request<void>(`/v1/ops/operators/${operator.id}`, { method: "PATCH", body: { disabled: operator.active } }), operator.active ? "Turned off" : "Turned back on");
                }
              }}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              {operator.active ? "Turn this account off" : "Turn this account back on"}
            </button>
          )}
          {operator?.two_step && (
            <button
              type="button"
              className={quietButton}
              disabled={busy}
              onClick={() => {
                if (window.confirm(`Turn off two-step sign-in for ${operator.display_name}? Use this only if they have lost their phone and their recovery codes. Their password alone will work until they set it up again.`)) {
                  save(request<void>(`/v1/ops/operators/${operator.id}`, { method: "PATCH", body: { reset_two_step: true } }), "Two-step sign-in reset");
                }
              }}
            >
              <KeyRound size={14} aria-hidden="true" />
              Reset their two-step sign-in
            </button>
          )}
        </div>
      </form>
    </>
  );
}

/** Setting up two-step sign-in: add the key to an authenticator app, prove it with a code, keep the recovery codes. */
function TwoStepSetup({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    request<{ secret: string; uri: string }>("/v1/ops/me/two-step/start", { method: "POST", body: {} }).then(setSetup, (error: unknown) => {
      said(error);
      onBack();
    });
    // Asked for once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (recovery) {
    return (
      <>
        <PageHeading trail="Site admin" title="Keep these recovery codes">
          Two-step sign-in is on. If you lose your phone, each of these codes signs you in once in place of the app's code. They are shown this once: copy them somewhere safe, away from your password.
        </PageHeading>
        <div className={`${CARD} max-w-xl px-6 py-6`}>
          <ul className="grid grid-cols-2 gap-2 font-mono text-[15px]">
            {recovery.map((entry) => (
              <li key={entry} className="rounded-lg bg-canvas px-3 py-2 text-center">
                {entry}
              </li>
            ))}
          </ul>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className={pillButton} onClick={() => void navigator.clipboard.writeText(recovery.join("\n")).then(() => toast.success("Copied"))}>
              Copy them
            </button>
            <button type="button" className={primaryPill} onClick={onBack}>
              I have kept them
            </button>
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      <Back onClick={onBack}>All operators</Back>
      <PageHeading trail="Site admin" title="Set up two-step sign-in">
        You need an authenticator app on your phone: Google Authenticator, Microsoft Authenticator, 1Password, Authy or any other. Nothing changes until a code from the app has been accepted here.
      </PageHeading>
      {!setup ? (
        <Loading />
      ) : (
        <form
          className={`${CARD} max-w-xl px-6 py-6`}
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            setBusy(true);
            request<{ recovery_codes: string[] }>("/v1/ops/me/two-step/confirm", { method: "POST", body: { code: code.trim() } }).then(
              (result) => {
                setRecovery(result.recovery_codes);
                onDone();
              },
              (error: unknown) => {
                setBusy(false);
                said(error);
              },
            );
          }}
        >
          <p className="font-medium">1. In the app, add an account and choose to enter a setup key</p>
          <p className="mt-2 text-xs font-medium text-muted">Setup key</p>
          <div className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 break-all rounded-xl bg-canvas px-3 py-2 font-mono text-[15px] tracking-[0.08em]">{setup.secret.replace(/(.{4})/g, "$1 ").trim()}</code>
            <button type="button" className={pillButton} onClick={() => void navigator.clipboard.writeText(setup.secret).then(() => toast.success("Copied"))}>
              Copy
            </button>
          </div>
          <p className="mt-2 text-xs text-muted">Time-based, six digits. On this phone, <a className="underline underline-offset-2" href={setup.uri}>open it in the app</a> instead.</p>
          <label className="mt-6 block font-medium">
            2. Enter the six-digit code the app now shows
            <input inputMode="numeric" autoComplete="one-time-code" className={`${fieldClass} mt-2 max-w-44 tracking-[0.2em]`} value={code} onChange={(event) => setCode(event.target.value)} placeholder="123 456" required />
          </label>
          <div className="mt-6 flex flex-wrap gap-2">
            <button type="submit" disabled={busy || code.replace(/\s/g, "").length < 6} className={primaryPill}>
              Turn it on
            </button>
            <button type="button" className={pillButton} onClick={onBack}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </>
  );
}
