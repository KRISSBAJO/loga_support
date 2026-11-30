import { Download } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, type AuditEntry, type AuditFacets, type AuditFilter } from "../../lib/api.ts";
import { pillButton, primaryPill } from "../../lib/ui.tsx";

// Who changed what in the workspace, and when. It can be read, narrowed and
// downloaded, never edited: the application itself can only add to it.

const select = "h-10 rounded-xl border border-line bg-surface px-3 text-sm font-medium";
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

      <div className="mb-5 flex flex-wrap items-center gap-2">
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
        <a href={api.auditExportUrl(filter)} download className={`${primaryPill} ml-auto`} onClick={() => window.setTimeout(load, 1500)}>
          <Download size={15} aria-hidden="true" />
          Download CSV
        </a>
      </div>

      {entries === null && <Loading />}
      {entries?.length === 0 && <p className="rounded-3xl border border-dashed border-line-strong px-6 py-12 text-center text-muted">Nothing matches.</p>}
      {entries && entries.length > 0 && (
        <div className="overflow-hidden rounded-3xl border border-line shadow-card">
          <table className="w-full">
            <thead>
              <tr className="bg-canvas text-left text-xs text-muted">
                <th className="px-5 py-2.5 font-medium">When</th>
                <th className="px-3 py-2.5 font-medium">Who</th>
                <th className="px-3 py-2.5 font-medium">What</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => {
                const more = details(entry.data);
                return (
                  <tr key={entry.id} className="border-t border-line align-top">
                    <td className="whitespace-nowrap px-5 py-3 text-xs tabular-nums text-muted">
                      {new Date(entry.created_at).toLocaleString(undefined, {
                        timeZone: facets.timezone,
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="px-3 py-3 font-medium">
                      {entry.actor_name ?? (entry.actor_type === "system" ? "System" : entry.actor_type === "operator" ? "Platform operator" : entry.actor_type === "api" ? "API key" : "Someone removed")}
                    </td>
                    <td className="px-3 py-3 pr-5">
                      <span className="block">{SAID[entry.action] ?? words(entry.action)}</span>
                      {more && <span className="mt-0.5 block break-words text-xs text-muted">{more}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {next && (
        <button onClick={() => void more()} disabled={loadingMore} className={`${pillButton} mt-4`}>
          {loadingMore ? "Loading…" : "Show older entries"}
        </button>
      )}
      <p className="mt-4 text-xs text-muted">
        Times are shown in {facets.timezone.replace(/_/g, " ")} time; the download gives them in UTC. Downloading the log is itself recorded here.
      </p>
    </>
  );
}
