import { Bot, Download, Filter, KeyRound, ScrollText, SearchX, ShieldUser, UserX, type LucideIcon } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, IconTile, SETTINGS_CARD } from "../../components/SettingsKit.tsx";
import { api, type AuditEntry, type AuditFacets, type AuditFilter } from "../../lib/api.ts";
import { Avatar, pillButton, primaryPill } from "../../lib/ui.tsx";

// Who changed what in the workspace, and when. It can be read, narrowed and
// downloaded, never edited: the application itself can only add to it.

const select = "h-9 rounded-full border border-line bg-surface pl-3.5 pr-8 text-[13px] font-medium transition-colors hover:border-line-strong";
/** For an entry with no named person: what did it instead. */
const ACTOR_ICON: Record<AuditEntry["actor_type"], LucideIcon> = {
  system: Bot,
  operator: ShieldUser,
  api: KeyRound,
  staff: UserX,
};
const PERIODS = [
  { days: 7, label: "Last 7 days" },
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 90 days" },
  { days: 0, label: "All time" },
] as const;

// How the commonest entries read. Anything not listed is shown from its own words.
const SAID: Record<string, string> = {
  "staff.signed_in": "Signed in",
  "staff.provisioned": "Was added to the team",
  "scim.enabled": "Turned on directory sync",
  "scim.token_replaced": "Made a new directory sync token",
  "scim.disabled": "Turned off directory sync",
  "sso.updated": "Changed single sign-on",
  "sso.removed": "Removed single sign-on",
  "workspace.provisioned": "Workspace created",
  "member.role_changed": "Changed a person's role",
  "member.custom_role_changed": "Gave a person a role",
  "role.created": "Added a role",
  "role.updated": "Changed a role's permissions",
  "role.deleted": "Deleted a role",
  "member.desks_changed": "Changed a person's desks",
  "member.removed": "Removed a person",
  "member.restored": "Restored a person",
  "invitation.sent": "Invited someone",
  "invitation.revoked": "Withdrew an invitation",
  "credential.created": "Created a credential",
  "credential.revoked": "Revoked a credential",
  "contact.erased": "Erased a customer's data",
  "export.requested": "Asked for a copy of the workspace's data",
  "export.downloaded": "Downloaded a copy of the workspace's data",
  "audit.exported": "Downloaded the audit log",
  "sla.updated": "Changed service targets",
  "domain.added": "Added a custom domain",
  "domain.verified": "Showed a custom domain is theirs",
  "domain.removed": "Removed a custom domain",
  "domain.lapsed": "Custom domain stopped serving: its DNS record was missing for days",
  "widget.updated": "Changed the sites that may show the widget",
  "sending_domain.added": "Added an address to send email from",
  "sending_domain.updated": "Changed the address email is sent from",
  "sending_domain.verified": "Showed the sending address is theirs",
  "sending_domain.removed": "Removed the address email is sent from",
  "sending_domain.lapsed": "Sending address stopped being used: its DNS record went missing",
  "retention.updated": "Changed the retention period",
  "retention.applied": "Retention removed old content",
  "automation.created": "Added an automation rule",
  "automation.updated": "Changed an automation rule",
  "automation.deleted": "Deleted an automation rule",
  "incident.status_changed": "Changed an incident's status",
};
const KIND: Record<string, string> = {
  staff: "Sign-ins",
  sso: "Single sign-on",
  member: "People",
  role: "Roles",
  invitation: "Invitations",
  credential: "Credentials",
  contact: "Customer data",
  export: "Data exports",
  audit: "Audit log",
  sla: "Service targets",
  retention: "Retention",
  queue: "Queues",
  webhook: "Webhooks",
  billing: "Billing",
  branding: "Branding",
  automation: "Automation",
  article: "Articles",
  organization: "Organizations",
  incident: "Incidents",
  employee: "Employees",
  employee_desk: "Employee desk",
  service: "Services",
  field: "Fields",
  context_field: "Verified context",
  workspace: "Workspace",
};
const words = (text: string) => {
  const spaced = text.replace(/[._]/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};

/** The details worth a glance: names and short values, not ids. */
function details(data: Record<string, unknown>): string {
  return Object.entries(data)
    .filter(([key, value]) => !key.endsWith("_id") && value !== null && value !== "" && (typeof value !== "object" || Array.isArray(value)))
    .map(([key, value]) => `${key.replace(/_/g, " ")}: ${Array.isArray(value) ? value.join(", ") || "none" : String(value)}`)
    .join(" · ");
}

const dateDaysAgo = (days: number, timeZone: string) => {
  // The day it is in the workspace's own zone, which is how the log counts days.
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(Date.now() - (days - 1) * 86_400_000);
  return parts;
};

export function AuditLogSettings({ onError }: { onError: (caught: unknown) => void }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [facets, setFacets] = useState<AuditFacets>({ kinds: [], people: [], timezone: "UTC" });
  const [days, setDays] = useState<number>(30);
  const [kind, setKind] = useState("");
  const [person, setPerson] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);

  const filter: AuditFilter = {
    ...(days > 0 ? { from: dateDaysAgo(days, facets.timezone) } : {}),
    ...(kind ? { action: kind } : {}),
    ...(person ? { actor: person } : {}),
  };
  const key = JSON.stringify(filter);

  const load = useCallback(() => {
    setEntries(null);
    api.auditLog(JSON.parse(key) as AuditFilter).then((result) => {
      setEntries(result.entries);
      setNext(result.next);
      setFacets(result.facets);
    }, onError);
  }, [key, onError]);
  useEffect(load, [load]);

  async function more() {
    if (!next) return;
    setLoadingMore(true);
    try {
      const result = await api.auditLog(filter, next);
      setEntries((current) => [...(current ?? []), ...result.entries]);
      setNext(result.next);
    } catch (error) {
      onError(error);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <PageHeading trail="Settings" title="Audit log">
        Who changed what in this workspace, and when: sign-ins, people and roles, credentials, data exports and erasures, and every setting.
        It can be read and downloaded but not edited, by anyone.
      </PageHeading>

      <section className={SETTINGS_CARD}>
        <CardHeader
          icon={ScrollText}
          tone="ink"
          title="Activity"
          description="Newest first. Narrow it by period, kind of change or person."
          aside={
            <a href={api.auditExportUrl(filter)} download className={primaryPill} onClick={() => window.setTimeout(load, 1500)}>
              <Download size={15} aria-hidden="true" />
              Download CSV
            </a>
          }
        />

        <div className="flex flex-wrap items-center gap-2 border-t border-line bg-stage/40 px-6 py-4 sm:px-7">
          <Filter size={14} className="mr-1 text-muted" aria-hidden="true" />
          <select aria-label="Period" className={select} value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {PERIODS.map((period) => (
              <option key={period.days} value={period.days}>
                {period.label}
              </option>
            ))}
          </select>
          <select aria-label="Kind of change" className={select} value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="">Everything</option>
            {facets.kinds.map((item) => (
              <option key={item} value={item}>
                {KIND[item] ?? words(item)}
              </option>
            ))}
          </select>
          <select aria-label="Person" className={select} value={person} onChange={(event) => setPerson(event.target.value)}>
            <option value="">Anyone</option>
            {facets.people.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </div>

        {entries === null && (
          <CardSection>
            <Loading />
          </CardSection>
        )}
        {entries?.length === 0 && (
          <CardSection>
            <EmptyState icon={SearchX} title="Nothing matches">
              Try a longer period, another kind of change, or anyone instead of one person.
            </EmptyState>
          </CardSection>
        )}
        {entries && entries.length > 0 && (
          <ul className="divide-y divide-line border-t border-line">
            {entries.map((entry) => {
              const more = details(entry.data);
              const actor =
                entry.actor_name ??
                (entry.actor_type === "system" ? "System" : entry.actor_type === "operator" ? "Platform operator" : entry.actor_type === "api" ? "API key" : "Someone removed");
              const when = new Date(entry.created_at);
              return (
                <li key={entry.id} className="flex items-start gap-4 px-6 py-4 sm:px-7">
                  {entry.actor_name ? (
                    <Avatar name={entry.actor_name} />
                  ) : (
                    <IconTile icon={ACTOR_ICON[entry.actor_type]} tone="muted" size="sm" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-[15px] font-semibold leading-snug">{SAID[entry.action] ?? words(entry.action)}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted">
                      <span className="font-medium text-ink">{actor}</span>
                      {entry.target_type && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{KIND[entry.target_type] ?? words(entry.target_type)}</span>
                        </>
                      )}
                    </p>
                    {more && <p className="mt-1 break-words text-[13px] leading-relaxed text-muted">{more}</p>}
                  </div>
                  <time dateTime={entry.created_at} className="shrink-0 whitespace-nowrap pt-0.5 text-right text-[13px] tabular-nums text-muted">
                    {when.toLocaleString(undefined, {
                      timeZone: facets.timezone,
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                    <span className="block text-xs">
                      {when.toLocaleString(undefined, {
                        timeZone: facets.timezone,
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  </time>
                </li>
              );
            })}
          </ul>
        )}
        {next && (
          <CardSection className="py-4 text-center">
            <button onClick={() => void more()} disabled={loadingMore} className={pillButton}>
              {loadingMore ? "Loading…" : "Show older entries"}
            </button>
          </CardSection>
        )}
      </section>
      <p className="mt-4 px-1 text-[13px] leading-relaxed text-muted">
        Times are shown in {facets.timezone.replace(/_/g, " ")} time; the download gives them in UTC. Downloading the log is itself recorded here.
      </p>
    </>
  );
}
