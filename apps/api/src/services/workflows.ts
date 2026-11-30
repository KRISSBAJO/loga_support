import { explainMatch, type AutomationAction, type AutomationConditions, type ConditionCheck, type RequestFacts, type Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import type { RuleInput } from "./automation.ts";

// What makes automation safe to rely on: every version of a rule is kept and
// can be gone back to; a rule can be tried against the requests the desk has
// really had before it is trusted; and for any request an administrator can
// ask "why is this where it is?" and be shown the rule, the version of it
// that ran, and each condition it met.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

type Snapshot = Pick<RuleInput, "name" | "enabled" | "mode" | "trigger" | "conditions" | "actions"> & { wait_hours: number | null };

const snapshotOf = (input: RuleInput): Snapshot => ({
  name: input.name,
  enabled: input.enabled,
  mode: input.mode,
  trigger: input.trigger,
  wait_hours: input.wait_hours ?? null,
  conditions: input.conditions,
  actions: input.actions,
});

/** Keeps the rule as it has just been saved. Called in the same transaction as the save. */
export async function recordVersion(tx: Tx, actor: Actor, ruleId: string, input: RuleInput, note: string | null = null): Promise<number> {
  const made = await tx.query<{ version: number }>(
    `INSERT INTO automation_rule_versions (workspace_id, rule_id, version, snapshot, note, saved_by)
     VALUES ($1, $2, (SELECT COALESCE(max(version), 0) + 1 FROM automation_rule_versions WHERE rule_id = $2), $3, $4, $5)
     RETURNING version`,
    [actor.workspaceId, ruleId, JSON.stringify(snapshotOf(input)), note, actor.membershipId],
  );
  return made.rows[0]!.version;
}

export async function listVersions(tx: Tx, ruleId: string) {
  if ((await tx.query("SELECT 1 FROM automation_rules WHERE id = $1", [ruleId])).rowCount === 0) throw new DomainError(404, "rule_not_found", "That rule does not exist.");
  const { rows } = await tx.query(
    `SELECT v.version, v.snapshot, v.note, v.saved_at, m.display_name AS saved_by,
            (SELECT count(*)::int FROM automation_runs x WHERE x.rule_id = v.rule_id AND x.rule_version = v.version AND x.outcome = 'applied') AS applied
       FROM automation_rule_versions v LEFT JOIN staff_memberships m ON m.id = v.saved_by
      WHERE v.rule_id = $1 ORDER BY v.version DESC LIMIT 100`,
    [ruleId],
  );
  return rows;
}

/** The rule as it was at one version, to be saved again as the newest. */
export async function versionToRestore(tx: Tx, ruleId: string, version: number): Promise<RuleInput> {
  const found = await tx.query<{ snapshot: Snapshot }>("SELECT snapshot FROM automation_rule_versions WHERE rule_id = $1 AND version = $2", [ruleId, version]);
  if (!found.rows[0]) throw new DomainError(404, "version_not_found", "That version does not exist.");
  return found.rows[0].snapshot;
}

// ---- Saying it in words ----------------------------------------------------------------------

interface Names {
  teams: Map<string, string>;
  applications: Map<string, string>;
  organizations: Map<string, string>;
  members: Map<string, string>;
}

async function names(tx: Tx): Promise<Names> {
  const read = async (sql: string) => new Map((await tx.query<{ id: string; name: string }>(sql)).rows.map((row) => [row.id, row.name]));
  return {
    teams: await read("SELECT id, name FROM teams"),
    applications: await read("SELECT id, name FROM applications"),
    organizations: await read("SELECT id, name FROM customer_organizations LIMIT 2000"),
    members: await read("SELECT id, display_name AS name FROM staff_memberships"),
  };
}

const quote = (text: string | null | undefined) => (text ? `“${text}”` : "nothing");

/** One condition, as a sentence someone who did not write the rule can read. */
function sentence(check: ConditionCheck, known: Names): string {
  const name = (map: Map<string, string>, id: string | null) => (id ? (map.get(id) ?? "one that no longer exists") : "none");
  switch (check.condition) {
    case "topic":
      return check.holds ? `Its topic is ${quote(check.wants)}.` : `Its topic is ${quote(check.has)}, not ${quote(check.wants)}.`;
    case "application_id":
      return check.holds ? `It came from ${name(known.applications, check.wants)}.` : `It came from ${name(known.applications, check.has)}, not ${name(known.applications, check.wants)}.`;
    case "organization_id":
      return check.holds ? `It is from ${name(known.organizations, check.wants)}.` : `It is not from ${name(known.organizations, check.wants)}.`;
    case "team_id":
      return check.holds ? `It is in the ${name(known.teams, check.wants)} queue.` : `It is in ${check.has ? `the ${name(known.teams, check.has)} queue` : "no queue"}, not ${name(known.teams, check.wants)}.`;
    default:
      return check.holds ? `Its subject or the customer's latest message says ${quote(check.has)}.` : `Neither its subject nor the customer's latest message says any of: ${check.wants}.`;
  }
}

/** What a rule does, one line for each action. */
export function actionsInWords(actions: AutomationAction[], known: Names): string[] {
  return actions.map((action) => {
    switch (action.type) {
      case "set_queue":
        return `Move it to the ${known.teams.get(action.team_id) ?? "a queue that no longer exists"} queue.`;
      case "assign":
        return `Give it to ${known.members.get(action.membership_id) ?? "someone no longer on the team"}.`;
      case "add_note":
        return "Add a team-only note.";
      case "send_reply":
        return "Send the customer an automatic reply.";
      default:
        return "Resolve it.";
    }
  });
}

// ---- Trying a rule before trusting it -----------------------------------------------------

const PREVIEW_REQUESTS = 300;

/**
 * Holds a rule's conditions against the requests this desk has really had,
 * newest first, and changes nothing. Says how many it would have acted on,
 * shows some of them with the reason, and shows the nearest misses with what
 * they lacked. Requests are judged as they stand now.
 */
export async function previewRule(tx: Tx, input: { conditions: AutomationConditions; actions: AutomationAction[] }) {
  const known = await names(tx);
  const { rows } = await tx.query<RequestFacts & { id: string; reference: string; created_at: Date }>(
    `SELECT t.id, t.reference, t.subject, t.category, t.application_id, t.organization_id, t.team_id, t.created_at,
            (SELECT m.body FROM messages m WHERE m.ticket_id = t.id AND m.author_type = 'contact' ORDER BY m.seq DESC LIMIT 1) AS latest
       FROM tickets t ORDER BY t.created_at DESC LIMIT $1`,
    [PREVIEW_REQUESTS],
  );
  const judged = rows.map((request) => {
    const checks = explainMatch(input.conditions, request);
    return { request, checks, missed: checks.filter((check) => !check.holds).length };
  });
  const show = (entry: (typeof judged)[number]) => ({
    ticket_id: entry.request.id,
    reference: entry.request.reference,
    subject: entry.request.subject,
    created_at: entry.request.created_at,
    reasons: entry.checks.map((check) => ({ holds: check.holds, says: sentence(check, known) })),
  });
  const matched = judged.filter((entry) => entry.missed === 0);
  return {
    looked_at: judged.length,
    matched: matched.length,
    would: actionsInWords(input.actions, known),
    /** With no conditions a rule acts on every request. Said plainly, because it is easy to do by mistake. */
    every_request: Object.keys(input.conditions).length === 0,
    examples: matched.slice(0, 15).map(show),
    near_misses: judged.filter((entry) => entry.missed > 0).sort((a, b) => a.missed - b.missed).slice(0, 8).map(show),
  };
}

// ---- "Why did this go to this team?" -----------------------------------------------------------

/**
 * How a request came to be where it is: where it started, every move since
 * and who or what made it, and for each rule that acted, the version that ran
 * and the conditions it met.
 */
export async function whyHere(tx: Tx, ticketId: string) {
  const found = await tx.query<RequestFacts & { reference: string; team: string | null; assignee: string | null }>(
    `SELECT t.reference, t.subject, t.category, t.application_id, t.organization_id, t.team_id, tm.name AS team, sm.display_name AS assignee,
            (SELECT m.body FROM messages m WHERE m.ticket_id = t.id AND m.author_type = 'contact' ORDER BY m.seq DESC LIMIT 1) AS latest
       FROM tickets t LEFT JOIN teams tm ON tm.id = t.team_id LEFT JOIN staff_memberships sm ON sm.id = t.assignee_id
      WHERE t.id = $1`,
    [ticketId],
  );
  const request = found.rows[0];
  if (!request) throw new DomainError(404, "not_found", "Ticket not found");
  const known = await names(tx);

  const events = await tx.query<{ type: string; actor_type: string; actor_id: string | null; data: Record<string, string | null | undefined>; created_at: Date }>(
    `SELECT type, actor_type, actor_id, data, created_at FROM ticket_events
      WHERE ticket_id = $1 AND type IN ('ticket.created', 'ticket.assigned') ORDER BY created_at, id`,
    [ticketId],
  );
  const steps = events.rows.map((event) => {
    const by = event.actor_type === "staff" ? (known.members.get(event.actor_id ?? "") ?? "Someone on the team") : event.actor_type === "system" ? "Automation" : "The application that sent it";
    const queue = event.data.team_id !== undefined ? (event.data.team_id ? `the ${known.teams.get(event.data.team_id) ?? "a queue that no longer exists"} queue` : "no queue") : null;
    const owner = event.data.assignee_id !== undefined ? (event.data.assignee_id ? (known.members.get(event.data.assignee_id) ?? "someone no longer on the team") : "nobody") : null;
    const what =
      event.type === "ticket.created"
        ? `It arrived${event.data.category ? ` with the topic ${quote(event.data.category)}` : " with no topic"} and started in ${queue ?? "no queue"}.`
        : [queue ? `moved it to ${queue}` : null, owner ? `gave it to ${owner}` : null].filter(Boolean).join(" and ") || "changed who has it";
    return { at: event.created_at, by: event.type === "ticket.created" ? null : by, automatic: event.actor_type === "system", what: event.type === "ticket.created" ? what : `${by} ${what}.` };
  });

  const runs = await tx.query<{ id: string; rule_id: string; name: string; outcome: string; actions: (AutomationAction & { done?: boolean; why?: string })[]; created_at: Date; rule_version: number | null; snapshot: Snapshot | null; current: AutomationConditions }>(
    `SELECT x.id::text AS id, x.rule_id, r.name, x.outcome, x.actions, x.created_at, x.rule_version, v.snapshot, r.conditions AS current
       FROM automation_runs x JOIN automation_rules r ON r.id = x.rule_id
       LEFT JOIN automation_rule_versions v ON v.rule_id = x.rule_id AND v.version = x.rule_version
      WHERE x.ticket_id = $1 ORDER BY x.id`,
    [ticketId],
  );
  return {
    reference: request.reference,
    now: { queue: request.team, owner: request.assignee },
    steps,
    rules: runs.rows.map((run) => {
      const conditions = run.snapshot?.conditions ?? run.current;
      const checks = explainMatch(conditions, request);
      return {
        id: run.id,
        rule_id: run.rule_id,
        name: run.snapshot?.name ?? run.name,
        version: run.rule_version,
        at: run.created_at,
        outcome: run.outcome,
        // Why it applied: each condition of the version that ran. A rule with none acts on every request.
        because: checks.length === 0 ? ["This rule has no conditions: it acts on every request."] : checks.map((check) => sentence(check, known)),
        did: run.actions.map((action, index) => ({
          says: actionsInWords([action], known)[0]!,
          done: run.outcome === "applied" ? action.done !== false : false,
          why_not: run.outcome === "would_apply" ? "The rule was in test mode, so nothing was changed." : run.outcome === "skipped_loop" ? "Stopped by loop protection." : (action.why ?? null),
          index,
        })),
      };
    }),
    /** The conditions are held against the request as it stands now, which may not be how it stood when the rule ran. */
    judged_as_of_now: true,
  };
}
