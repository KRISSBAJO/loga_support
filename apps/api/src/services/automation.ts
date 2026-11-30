import type { AutomationAction, AutomationConditions, AutomationTrigger, Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { recordVersion } from "./workflows.ts";

// Managing automation rules. The engine that runs them is in the shared
// package (packages/db/src/automation.ts), because the worker runs it too.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface RuleInput {
  name: string;
  enabled: boolean;
  mode: "test" | "live";
  trigger: AutomationTrigger;
  wait_hours?: number | null | undefined;
  conditions: AutomationConditions;
  actions: AutomationAction[];
}

const MAX_RULES = 50;
const notFound = () => new DomainError(404, "rule_not_found", "That rule does not exist.");

async function audit(tx: Tx, actor: Actor, action: string, id: string, data: object): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'automation_rule', $4, $5)`,
    [actor.workspaceId, actor.membershipId, action, id, JSON.stringify(data)],
  );
}

/** Everything a rule points at must exist on this desk, so a rule cannot be saved that could never work. */
async function check(tx: Tx, desk: string, input: RuleInput): Promise<void> {
  const invalid = (message: string) => new DomainError(422, "invalid_rule", message);
  if ((input.trigger === "waiting_on_customer") !== (input.wait_hours != null)) {
    throw invalid(input.trigger === "waiting_on_customer" ? "Say how many hours to wait." : "Only a waiting rule has a number of hours.");
  }
  const exists = async (sql: string, id: string) => (await tx.query(sql, [id])).rowCount !== 0;
  const { conditions } = input;
  if (conditions.application_id && !(await exists("SELECT 1 FROM applications WHERE id = $1", conditions.application_id))) throw invalid("That application does not exist.");
  if (conditions.team_id && !(await exists("SELECT 1 FROM teams WHERE id = $1", conditions.team_id))) throw invalid("That queue does not exist.");
  if (conditions.organization_id) {
    if (desk !== "customer") throw invalid("Organizations belong to customer support.");
    if (!(await exists("SELECT 1 FROM customer_organizations WHERE id = $1", conditions.organization_id))) throw invalid("That organization does not exist.");
  }
  for (const action of input.actions) {
    if (action.type === "set_queue" && !(await exists("SELECT 1 FROM teams WHERE id = $1", action.team_id))) throw invalid("That queue does not exist.");
    if (
      action.type === "assign" &&
      (await tx.query("SELECT 1 FROM staff_memberships WHERE id = $1 AND deactivated_at IS NULL AND $2 = ANY (desks)", [action.membership_id, desk])).rowCount === 0
    ) {
      throw invalid("That person is not on this desk.");
    }
  }
  if (input.actions.filter((action) => action.type === "resolve").length > 1) throw invalid("A rule resolves a request once.");
}

const SUMMARY = `r.id, r.name, r.enabled, r.mode, r.trigger, r.wait_hours, r.conditions, r.actions, r.created_at, r.updated_at,
  (SELECT max(v.version) FROM automation_rule_versions v WHERE v.rule_id = r.id) AS version,
  (SELECT count(*)::int FROM automation_runs x WHERE x.rule_id = r.id AND x.outcome = 'applied' AND x.created_at > now() - interval '7 days') AS applied_7d,
  (SELECT count(*)::int FROM automation_runs x WHERE x.rule_id = r.id AND x.outcome = 'would_apply' AND x.created_at > now() - interval '7 days') AS would_apply_7d,
  (SELECT count(*)::int FROM automation_runs x WHERE x.rule_id = r.id AND x.outcome = 'skipped_loop' AND x.created_at > now() - interval '7 days') AS stopped_7d`;

/** The desk's rules in the order they run, with what a rule can point at. */
export async function listRules(tx: Tx, desk: "customer" | "employee") {
  const rules = await tx.query(`SELECT ${SUMMARY} FROM automation_rules r ORDER BY r.position, r.created_at`);
  const [teams, members, applications, organizations] = await Promise.all([
    tx.query("SELECT id, name FROM teams ORDER BY lower(name)"),
    tx.query("SELECT id, display_name AS name FROM staff_memberships WHERE deactivated_at IS NULL AND $1 = ANY (desks) ORDER BY lower(display_name)", [desk]),
    tx.query("SELECT id, name FROM applications ORDER BY lower(name)"),
    desk === "customer" ? tx.query("SELECT id, name FROM customer_organizations ORDER BY lower(name) LIMIT 500") : Promise.resolve({ rows: [] }),
  ]);
  return {
    rules: rules.rows,
    options: { teams: teams.rows, members: members.rows, applications: applications.rows, organizations: organizations.rows },
  };
}

async function getRule(tx: Tx, id: string) {
  const { rows } = await tx.query(`SELECT ${SUMMARY} FROM automation_rules r WHERE r.id = $1`, [id]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

export async function createRule(tx: Tx, actor: Actor, desk: "customer" | "employee", input: RuleInput) {
  const count = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM automation_rules");
  if (count.rows[0]!.n >= MAX_RULES) throw new DomainError(422, "too_many_rules", `A desk can have ${MAX_RULES} rules.`);
  await check(tx, desk, input);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO automation_rules (workspace_id, name, enabled, mode, trigger, wait_hours, conditions, actions, position, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, (SELECT COALESCE(max(position), 0) + 1 FROM automation_rules), $9) RETURNING id`,
    [actor.workspaceId, input.name, input.enabled, input.mode, input.trigger, input.wait_hours ?? null, JSON.stringify(input.conditions), JSON.stringify(input.actions), actor.membershipId],
  );
  await recordVersion(tx, actor, rows[0]!.id, input);
  await audit(tx, actor, "automation.created", rows[0]!.id, { name: input.name, mode: input.mode });
  return getRule(tx, rows[0]!.id);
}

export async function updateRule(tx: Tx, actor: Actor, desk: "customer" | "employee", id: string, input: RuleInput, note: string | null = null) {
  const before = await tx.query<{ mode: string; enabled: boolean }>("SELECT mode, enabled FROM automation_rules WHERE id = $1 FOR UPDATE", [id]);
  if (!before.rows[0]) throw notFound();
  await check(tx, desk, input);
  await tx.query(
    `UPDATE automation_rules SET name = $2, enabled = $3, mode = $4, trigger = $5, wait_hours = $6, conditions = $7, actions = $8, updated_at = now() WHERE id = $1`,
    [id, input.name, input.enabled, input.mode, input.trigger, input.wait_hours ?? null, JSON.stringify(input.conditions), JSON.stringify(input.actions)],
  );
  // Going live, or being switched off, is what someone will ask about later.
  const version = await recordVersion(tx, actor, id, input, note);
  await audit(tx, actor, "automation.updated", id, { name: input.name, mode: input.mode, enabled: input.enabled, was: before.rows[0], version, ...(note ? { note } : {}) });
  return getRule(tx, id);
}

export async function deleteRule(tx: Tx, actor: Actor, id: string): Promise<void> {
  const removed = await tx.query<{ name: string }>("DELETE FROM automation_rules WHERE id = $1 RETURNING name", [id]);
  if (!removed.rows[0]) throw notFound();
  await audit(tx, actor, "automation.deleted", id, { name: removed.rows[0].name });
}

/** What a rule has done, would have done, or was stopped from doing, newest first. */
export async function ruleRuns(tx: Tx, id: string) {
  if ((await tx.query("SELECT 1 FROM automation_rules WHERE id = $1", [id])).rowCount === 0) throw notFound();
  const { rows } = await tx.query(
    `SELECT x.id::text AS id, x.outcome, x.actions, x.created_at, t.id AS ticket_id, t.reference, t.subject
       FROM automation_runs x JOIN tickets t ON t.id = x.ticket_id
      WHERE x.rule_id = $1 ORDER BY x.id DESC LIMIT 100`,
    [id],
  );
  return rows;
}
