import { CheckCircle2, FileSpreadsheet, FileUp, MailPlus, Send, TriangleAlert, UsersRound } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { BackLink, CardHeader, CardSection, EmptyState, FIELD_LABEL, SETTINGS_CARD, SectionHeading, StatusPill } from "../../components/SettingsKit.tsx";
import { api, type AdminQueue, type BulkInviteResult, type BulkInviteRow, type StaffRole } from "../../lib/api.ts";
import { QueueDot, pillButton, primaryPill } from "../../lib/ui.tsx";
import { cells } from "./EmployeeImport.tsx";

// Inviting a whole team at once: pasted from Excel or Google Sheets, a CSV
// file, a list typed in Notepad, or addresses copied out of an email. The
// server checks every line as you go, so you see who will be invited and who
// will not, and why, before anything is sent.

const MAX_ROWS = 2000;
const EMAIL = /[^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+/;
const ROLE_WORDS = new Set(["admin", "administrator", "agent"]);
/** Several queues in one cell: "Billing; Support". */
const splitQueues = (value: string) => value.split(/[;|]/).map((queue) => queue.trim()).filter(Boolean);

/** Addresses pulled out of free text, such as "Ada Brooks <ada@x.com>; sam@x.com". */
function fromLooseText(text: string): BulkInviteRow[] {
  const found: BulkInviteRow[] = [];
  const pattern = /(?:"?([^"<>,;\n]+?)"?\s*<\s*([^<>\s]+@[^<>\s]+)\s*>)|([^\s<>,;"']+@[^\s<>,;"']+\.[^\s<>,;"']+)/g;
  for (const match of text.matchAll(pattern)) {
    if (match[2]) found.push({ email: match[2], name: match[1]?.trim() || null });
    else if (match[3]) found.push({ email: match[3] });
  }
  return found;
}

/** Reads the list: by its headings where it has them; otherwise each cell for what it looks like. */
export function understandInvites(text: string): BulkInviteRow[] {
  const rows = cells(text);
  if (rows.length === 0) return [];
  // Addresses copied from an email's To line, or several to a line: take every address there is.
  if (rows.some((row) => row.filter((value) => EMAIL.test(value)).length > 1) || /<[^>]+@[^>]+>/.test(text)) return fromLooseText(text);

  const heading = rows[0]!.map((value) => value.toLowerCase().replace(/[^a-z]/g, ""));
  const titled = heading.some((value) => value.includes("email")) && !rows[0]!.some((value) => EMAIL.test(value));
  if (titled) {
    const at = (...names: string[]) => heading.findIndex((value) => names.some((name) => value.includes(name)));
    const email = at("email");
    const name = at("fullname", "name");
    const first = at("firstname");
    const last = at("lastname", "surname");
    const role = at("role", "access");
    const queue = at("queue", "team");
    return rows.slice(1).map((row) => ({
      email: row[email] ?? "",
      name: (name >= 0 && name !== email ? row[name] : [first >= 0 ? row[first] : "", last >= 0 ? row[last] : ""].join(" ").trim()) || null,
      role: role >= 0 ? row[role] || null : null,
      queues: queue >= 0 && row[queue] ? splitQueues(row[queue]!) : null,
    }));
  }
  return rows.map((row) => {
    const email = row.find((value) => EMAIL.test(value)) ?? row[0] ?? "";
    const rest = row.filter((value) => value !== email && value !== "");
    const role = rest.find((value) => ROLE_WORDS.has(value.toLowerCase())) ?? null;
    const others = rest.filter((value) => value !== role);
    return { email, name: others[0] ?? null, role, queues: others.length > 1 ? others.slice(1).flatMap(splitQueues) : null };
  });
}

const OUTCOME: Record<string, { label: string; tone: "good" | "muted" | "danger" | "warn" }> = {
  invite: { label: "Will be invited", tone: "good" },
  already_member: { label: "Already on the team", tone: "muted" },
  already_invited: { label: "Already waiting", tone: "muted" },
  invalid_email: { label: "Not an email", tone: "danger" },
  listed_twice: { label: "Listed twice", tone: "warn" },
  unknown_queue: { label: "Unknown queue", tone: "danger" },
  bad_role: { label: "Unknown role", tone: "danger" },
  name_too_long: { label: "Name too long", tone: "danger" },
};

export function BulkInvite(props: { onBack: () => void; onDone: (message: string) => void; onError: (caught: unknown) => void }) {
  const [text, setText] = useState("");
  const [role, setRole] = useState<StaffRole>("agent");
  const [queues, setQueues] = useState<AdminQueue[]>([]);
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [check, setCheck] = useState<BulkInviteResult | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [onlyProblems, setOnlyProblems] = useState(false);
  const rows = useMemo(() => understandInvites(text), [text]);

  useEffect(() => {
    api.adminQueues().then((overview) => setQueues(overview.queues), () => setQueues([]));
  }, []);

  // The server checks the list as it stands, a moment after the last change.
  useEffect(() => {
    if (rows.length === 0 || rows.length > MAX_ROWS) {
      setCheck(null);
      return;
    }
    let current = true;
    setChecking(true);
    const timer = window.setTimeout(() => {
      api.bulkInvite({ rows, role, team_ids: teamIds, dry_run: true }).then(
        (result) => current && setCheck(result),
        (caught) => current && props.onError(caught),
      ).finally(() => current && setChecking(false));
    }, 450);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, role, teamIds]);

  async function send() {
    setBusy(true);
    try {
      const result = await api.bulkInvite({ rows, role, team_ids: teamIds, dry_run: false });
      const minutes = Math.max(1, Math.ceil(result.sending_seconds / 60));
      props.onDone(
        result.invited === 0
          ? "Nobody new to invite."
          : `${result.invited} ${result.invited === 1 ? "invitation is" : "invitations are"} going out${result.invited > 20 ? `, over about ${minutes} ${minutes === 1 ? "minute" : "minutes"}` : ""}. Each link works for 7 days.`,
      );
    } catch (caught) {
      props.onError(caught);
      setBusy(false);
    }
  }

  const shown = (check?.rows ?? []).filter((row) => !onlyProblems || row.outcome !== "invite");
  const problems = check ? check.rows.filter((row) => row.outcome !== "invite").length : 0;
  const ready = check?.invited ?? 0;

  return (
    <>
      <BackLink label="People" onClick={props.onBack} />
      <PageHeading trail="Settings / People" title="Invite a list">
        Bring in a whole team at once. Paste from Excel or Google Sheets, choose a CSV file, type one person per line, or paste addresses copied from
        an email. Each person gets their own link and chooses their password.
      </PageHeading>

      <div className="max-w-5xl space-y-6">
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={FileSpreadsheet}
            title="Your list"
            description="Columns can be email, name, role and queue, in any order. A first row of headings is recognised."
            aside={
              <label className={`${pillButton} cursor-pointer has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink/30`}>
                <FileUp size={14} aria-hidden="true" />
                Choose a file
                <input
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void file.text().then(setText);
                    event.target.value = "";
                  }}
                />
              </label>
            }
          />
          <CardSection>
            <label className={FIELD_LABEL} htmlFor="invite-rows">
              People to invite
            </label>
            <textarea
              id="invite-rows"
              className="mt-2 min-h-48 w-full rounded-xl border border-line bg-surface px-4 py-3 font-mono text-[13px] leading-relaxed transition-colors placeholder:text-muted focus:border-ink"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={"email,name,role,queue\nada@yourcompany.com,Ada Brooks,agent,Billing\nsam@yourcompany.com,Sam Ortiz,admin,Billing; Support\n\nOr just one address per line."}
              spellCheck={false}
            />
            <p className="mt-2 text-xs leading-relaxed text-muted">
              From Excel or Google Sheets, select the cells and paste them here. From an .xlsx file, save it as CSV first (File, Save as, CSV). Up to{" "}
              {MAX_ROWS.toLocaleString()} people at a time.
            </p>
          </CardSection>

          <CardSection>
            <div className="grid gap-6 md:grid-cols-2">
              <fieldset>
                <legend className={FIELD_LABEL}>Role, where a line does not say</legend>
                <div className="mt-2 grid max-w-sm grid-cols-2 gap-1 rounded-full bg-stage p-1">
                  {(["agent", "admin"] as const).map((choice) => (
                    <button
                      key={choice}
                      type="button"
                      aria-pressed={role === choice}
                      onClick={() => setRole(choice)}
                      className={`h-8 rounded-full px-2 text-xs font-semibold transition-colors ${role === choice ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"}`}
                    >
                      {choice === "agent" ? "Agent" : "Administrator"}
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend className={FIELD_LABEL}>Queues, where a line does not say</legend>
                {queues.length === 0 ? (
                  <p className="mt-2 text-[13px] text-muted">No queues yet. People can be added to queues later.</p>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {queues.map((queue) => {
                      const on = teamIds.includes(queue.id);
                      return (
                        <button
                          key={queue.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setTeamIds(on ? teamIds.filter((id) => id !== queue.id) : [...teamIds, queue.id])}
                          className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition-colors ${
                            on ? "border-ink bg-ink text-white" : "border-line text-muted hover:border-line-strong hover:text-ink"
                          }`}
                        >
                          <QueueDot color={queue.color} />
                          {queue.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </fieldset>
            </div>
          </CardSection>
        </section>

        <section className={SETTINGS_CARD}>
          <CardHeader icon={UsersRound} title="Before anything is sent" description="Every line, checked against your team as it is now." />
          <CardSection>
            {rows.length === 0 ? (
              <EmptyState icon={MailPlus} title="No one listed yet">
                Paste or type a list above. You'll see here who will be invited, and who will not and why.
              </EmptyState>
            ) : rows.length > MAX_ROWS ? (
              <p className="flex items-center gap-2 rounded-xl bg-danger-soft px-4 py-3 text-[13px] font-medium text-danger">
                <TriangleAlert size={15} aria-hidden="true" />
                {rows.length.toLocaleString()} people is more than {MAX_ROWS.toLocaleString()}. Split the list and invite it in parts.
              </p>
            ) : !check ? (
              <p className="text-[13px] text-muted">Checking {rows.length.toLocaleString()} people…</p>
            ) : (
              <>
                <div className="grid gap-3 sm:grid-cols-4">
                  {[
                    { label: "Will be invited", value: check.invited, tone: "text-verified" },
                    { label: "Already on the team", value: check.counts.already_member ?? 0, tone: "text-muted" },
                    { label: "Already waiting", value: check.counts.already_invited ?? 0, tone: "text-muted" },
                    { label: "Need fixing", value: check.left_out - (check.counts.already_member ?? 0) - (check.counts.already_invited ?? 0), tone: "text-danger" },
                  ].map((stat) => (
                    <div key={stat.label} className="rounded-2xl bg-stage px-4 py-3">
                      <p className={`text-2xl font-semibold tabular-nums tracking-tight ${stat.value > 0 ? stat.tone : "text-muted"}`}>{stat.value.toLocaleString()}</p>
                      <p className="mt-0.5 text-xs text-muted">{stat.label}</p>
                    </div>
                  ))}
                </div>

                <div className="mt-5">
                  <SectionHeading
                    icon={checking ? undefined : CheckCircle2}
                    title={checking ? "Checking again…" : `${check.rows.length.toLocaleString()} ${check.rows.length === 1 ? "line" : "lines"}`}
                    aside={
                      problems > 0 ? (
                        <button type="button" className={pillButton} aria-pressed={onlyProblems} onClick={() => setOnlyProblems(!onlyProblems)}>
                          {onlyProblems ? "Show every line" : `Show the ${problems} left out`}
                        </button>
                      ) : undefined
                    }
                  />
                  <div className="mt-3 max-h-[28rem] overflow-auto rounded-2xl border border-line">
                    <table className="w-full min-w-[40rem] text-left text-[13px]">
                      <thead className="sticky top-0 bg-stage">
                        <tr>
                          {["Line", "Email", "Name", "Role", "Queues", ""].map((heading) => (
                            <th key={heading} className={`${FIELD_LABEL} px-4 py-3`}>
                              {heading}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {shown.slice(0, 300).map((row) => (
                          <tr key={row.line} className={row.outcome === "invite" ? "" : "bg-canvas/60"}>
                            <td className="px-4 py-2.5 tabular-nums text-muted">{row.line}</td>
                            <td className="max-w-[16rem] truncate px-4 py-2.5 font-medium">{row.email || "—"}</td>
                            <td className="px-4 py-2.5">{row.name ?? <span className="text-muted">They choose</span>}</td>
                            <td className="px-4 py-2.5 text-muted">{row.role === "admin" ? "Administrator" : "Agent"}</td>
                            <td className="px-4 py-2.5 text-muted">{row.queues.length ? row.queues.join(", ") : "—"}</td>
                            <td className="px-4 py-2.5">
                              <span title={row.message ?? undefined}>
                                <StatusPill tone={OUTCOME[row.outcome]?.tone ?? "muted"} dot>
                                  {OUTCOME[row.outcome]?.label ?? row.outcome}
                                </StatusPill>
                              </span>
                              {row.message && row.outcome !== "already_member" && row.outcome !== "already_invited" && (
                                <p className="mt-1 text-xs text-muted">{row.message}</p>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {shown.length > 300 && <p className="mt-2 text-xs text-muted">And {(shown.length - 300).toLocaleString()} more lines like these.</p>}
                </div>
              </>
            )}
          </CardSection>

          <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-7 py-4">
            <p className="max-w-md text-xs leading-relaxed text-muted">
              Lines left out are skipped; everyone else is invited. People already waiting are not emailed again: use "Send again to everyone" on
              the People page for that. Long lists go out steadily, a couple a second.
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={props.onBack} className={pillButton} disabled={busy}>
                Cancel
              </button>
              <button type="button" disabled={busy || checking || ready === 0} onClick={() => void send()} className={primaryPill}>
                <Send size={14} aria-hidden="true" />
                {busy ? "Sending…" : ready > 0 ? `Invite ${ready.toLocaleString()} ${ready === 1 ? "person" : "people"}` : "Invite"}
              </button>
            </div>
          </footer>
        </section>
      </div>
    </>
  );
}
