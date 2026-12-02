import { enqueueJob, JOBS, withWorkspace, type DeliverNotificationPayload, type NotifyStaffPayload, type Pool, type Tx } from "./index.ts";
import type { DeliverWebhookPayload, WebhookEvent } from "./webhooks.ts";

// Automation rules: "when this happens, if these are true, do that".
//
// The engine lives here, in the shared package, because two processes run it:
// the API, in the same transaction as the event that triggers a rule, and the
// worker, on a timer, for rules about how long the team has been waiting.
//
// What an automation does is the system's doing, never an agent's: its
// messages have no author, its events carry the actor "system", and an
// automatic reply does not count as the team's reply. It does not stop the
// reply clock or mark the request as waiting for the customer.
//
// Loop protection is here and not optional: see `guard` below.

export type AutomationTrigger = "request_created" | "customer_replied" | "waiting_on_customer";

/** All that are present must hold. */
export interface AutomationConditions {
  /** The request's topic (category), exactly. */
  topic?: string;
  application_id?: string;
  organization_id?: string;
  team_id?: string;
  /** Words or phrases, separated by commas; any one of them in the subject or the customer's latest message. */
  contains?: string;
}

export type AutomationAction =
  | { type: "set_queue"; team_id: string }
  | { type: "assign"; membership_id: string }
  | { type: "add_note"; body: string }
  | { type: "send_reply"; body: string }
  | { type: "resolve"; reason: string };

export interface AutomationRule {
  id: string;
  name: string;
  desk: "customer" | "employee";
  mode: "test" | "live";
  trigger: AutomationTrigger;
  wait_hours: number | null;
  conditions: AutomationConditions;
  actions: AutomationAction[];
}

/** A rule acts on one request at most this often. */
export const RULE_REPEAT_MINUTES = 60;
/** Automation acts on one request at most this many times in a day. */
export const DAILY_RUN_LIMIT = 10;

// ---- Events and the webhooks they set off -----------------------------------

/** Queues one webhook delivery. */
export async function queueDelivery(
  tx: Tx,
  workspaceId: string,
  endpointId: string,
  event: string,
  ticketId: string | null,
  messageId: string | null,
): Promise<string> {
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO webhook_deliveries (workspace_id, endpoint_id, event_type, ticket_id, message_id)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [workspaceId, endpointId, event, ticketId, messageId],
  );
  const id = rows[0]!.id;
  await enqueueJob(tx, JOBS.deliverWebhook, { workspaceId, deliveryId: id } satisfies DeliverWebhookPayload);
  return id;
}

/**
 * Called for every ticket event. Works out whether it is one a workspace can
 * subscribe to and, if any endpoint wants it, queues a delivery in the same
 * transaction as the change itself. An internal note is never an event.
 */
export async function queueWebhooksForEvent(
  tx: Tx,
  workspaceId: string,
  ticketId: string,
  type: string,
  actor: { type: string },
  data: Record<string, unknown>,
): Promise<void> {
  let event: WebhookEvent | null = null;
  if (type === "ticket.created" || type === "ticket.assigned" || type === "ticket.resolved" || type === "ticket.reopened") {
    event = type;
  } else if (type === "message.created" && data.visibility === "public") {
    event = actor.type === "staff" ? "ticket.reply_sent" : actor.type === "contact" ? "ticket.customer_replied" : null;
  }
  if (!event) return;
  // Employee requests stay inside the company's own walls.
  const endpoints = await tx.query<{ id: string }>(
    `SELECT e.id FROM webhook_endpoints e
     JOIN tickets t ON t.workspace_id = e.workspace_id AND t.id = $2 AND t.desk = 'customer'
     WHERE e.disabled_at IS NULL AND $1 = ANY(e.events)
       AND (e.environment_id IS NULL OR e.environment_id = t.environment_id)`,
    [event, ticketId],
  );
  const messageId = typeof data.message_id === "string" ? data.message_id : null;
  for (const endpoint of endpoints.rows) {
    await queueDelivery(tx, workspaceId, endpoint.id, event, ticketId, messageId);
  }
}

async function systemEvent(tx: Tx, workspaceId: string, ticketId: string, type: string, data: Record<string, unknown>): Promise<void> {
  await tx.query(
    `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id, data) VALUES ($1, $2, $3, 'system', NULL, $4)`,
    [workspaceId, ticketId, type, JSON.stringify(data)],
  );
  await queueWebhooksForEvent(tx, workspaceId, ticketId, type, { type: "system" }, data);
}

// ---- Matching ----------------------------------------------------------------

interface Facts {
  id: string;
  desk: "customer" | "employee";
  status: string;
  contact_id: string;
  category: string | null;
  application_id: string;
  organization_id: string | null;
  team_id: string | null;
  subject: string;
  latest: string | null;
}

async function factsFor(tx: Tx, ticketId: string): Promise<Facts | null> {
  const { rows } = await tx.query<Facts>(
    `SELECT t.id, t.desk, t.status, t.contact_id, t.category, t.application_id, t.organization_id, t.team_id, t.subject,
            (SELECT m.body FROM messages m WHERE m.ticket_id = t.id AND m.author_type = 'contact' ORDER BY m.seq DESC LIMIT 1) AS latest
       FROM tickets t WHERE t.id = $1 FOR UPDATE OF t`,
    [ticketId],
  );
  return rows[0] ?? null;
}

/** Whether every condition the rule states is true of the request. A rule with none matches every request. */
export function matches(conditions: AutomationConditions, facts: Omit<Facts, "id" | "desk" | "status" | "contact_id">): boolean {
  if (conditions.topic && conditions.topic !== facts.category) return false;
  if (conditions.application_id && conditions.application_id !== facts.application_id) return false;
  if (conditions.organization_id && conditions.organization_id !== facts.organization_id) return false;
  if (conditions.team_id && conditions.team_id !== facts.team_id) return false;
  if (conditions.contains) {
    const text = `${facts.subject}\n${facts.latest ?? ""}`.toLowerCase();
    const wanted = conditions.contains
      .split(",")
      .map((phrase) => phrase.trim().toLowerCase())
      .filter(Boolean);
    if (wanted.length > 0 && !wanted.some((phrase) => text.includes(phrase))) return false;
  }
  return true;
}

/** One condition of a rule, held against one request: whether it is true, and the two things compared. */
export interface ConditionCheck {
  condition: keyof AutomationConditions;
  holds: boolean;
  /** What the rule asks for. An id, for the caller to put a name to, except for topic and contains. */
  wants: string;
  /** What the request has. */
  has: string | null;
}

/**
 * The same judgement as `matches`, shown working: every condition the rule
 * states, and whether this request meets it. A rule applies when all hold.
 * This is what "why did this rule act on this request?" is answered from.
 */
export function explainMatch(conditions: AutomationConditions, facts: RequestFacts): ConditionCheck[] {
  const checks: ConditionCheck[] = [];
  if (conditions.topic) checks.push({ condition: "topic", holds: conditions.topic === facts.category, wants: conditions.topic, has: facts.category });
  if (conditions.application_id) checks.push({ condition: "application_id", holds: conditions.application_id === facts.application_id, wants: conditions.application_id, has: facts.application_id });
  if (conditions.organization_id) checks.push({ condition: "organization_id", holds: conditions.organization_id === facts.organization_id, wants: conditions.organization_id, has: facts.organization_id });
  if (conditions.team_id) checks.push({ condition: "team_id", holds: conditions.team_id === facts.team_id, wants: conditions.team_id, has: facts.team_id });
  if (conditions.contains) {
    const text = `${facts.subject}\n${facts.latest ?? ""}`.toLowerCase();
    const wanted = conditions.contains.split(",").map((phrase) => phrase.trim().toLowerCase()).filter(Boolean);
    const found = wanted.find((phrase) => text.includes(phrase)) ?? null;
    checks.push({ condition: "contains", holds: wanted.length === 0 || found !== null, wants: wanted.join(", "), has: found });
  }
  return checks;
}

/** What a rule's conditions are judged on. */
export type RequestFacts = Omit<Facts, "id" | "desk" | "status" | "contact_id">;

// ---- Acting ------------------------------------------------------------------

type Done = AutomationAction & { done: boolean; why?: string };

async function carryOut(tx: Tx, workspaceId: string, facts: Facts, action: AutomationAction): Promise<Done> {
  const skipped = (why: string): Done => ({ ...action, done: false, why });
  switch (action.type) {
    case "set_queue": {
      const team = await tx.query("SELECT 1 FROM teams WHERE id = $1 AND desk = $2", [action.team_id, facts.desk]);
      if (team.rowCount === 0) return skipped("That queue no longer exists.");
      if (facts.team_id === action.team_id) return skipped("Already in that queue.");
      await tx.query("UPDATE tickets SET team_id = $2, version = version + 1, updated_at = now() WHERE id = $1", [facts.id, action.team_id]);
      facts.team_id = action.team_id;
      await systemEvent(tx, workspaceId, facts.id, "ticket.assigned", { team_id: action.team_id });
      return { ...action, done: true };
    }
    case "assign": {
      const member = await tx.query("SELECT 1 FROM staff_memberships WHERE id = $1 AND deactivated_at IS NULL AND $2 = ANY (desks)", [
        action.membership_id,
        facts.desk,
      ]);
      if (member.rowCount === 0) return skipped("That person is no longer on this desk.");
      await tx.query("UPDATE tickets SET assignee_id = $2, version = version + 1, updated_at = now() WHERE id = $1", [facts.id, action.membership_id]);
      await systemEvent(tx, workspaceId, facts.id, "ticket.assigned", { assignee_id: action.membership_id });
      await enqueueJob(tx, JOBS.notifyStaff, {
        workspaceId,
        membershipId: action.membership_id,
        ticketId: facts.id,
        kind: "assigned",
      } satisfies NotifyStaffPayload);
      return { ...action, done: true };
    }
    case "add_note":
    case "send_reply": {
      if (facts.status === "closed") return skipped("The request is closed.");
      const visibility = action.type === "send_reply" ? "public" : "internal";
      const message = await tx.query<{ id: string }>(
        `INSERT INTO messages (workspace_id, ticket_id, author_type, channel, visibility, body)
         VALUES ($1, $2, 'system', 'automation', $3, $4) RETURNING id`,
        [workspaceId, facts.id, visibility, action.body],
      );
      const messageId = message.rows[0]!.id;
      if (visibility === "public") {
        // Told like any reply, by email and in their portal. The reply clock is left alone:
        // an automatic message is not the team's answer.
        const notification = await tx.query<{ id: string }>(
          "INSERT INTO notifications (workspace_id, ticket_id, message_id, contact_id) VALUES ($1, $2, $3, $4) RETURNING id",
          [workspaceId, facts.id, messageId, facts.contact_id],
        );
        await enqueueJob(tx, JOBS.deliverNotification, { workspaceId, notificationId: notification.rows[0]!.id } satisfies DeliverNotificationPayload);
      }
      await tx.query("UPDATE tickets SET version = version + 1, updated_at = now() WHERE id = $1", [facts.id]);
      await systemEvent(tx, workspaceId, facts.id, "message.created", { message_id: messageId, visibility, automated: true });
      return { ...action, done: true };
    }
    case "resolve": {
      if (facts.status !== "open") return skipped("The request is not open.");
      await tx.query(
        `UPDATE tickets t
            SET status = 'resolved', resolved_at = now(), resolution_reason = $2,
                reopen_until = now() + make_interval(days => w.reopen_window_days),
                next_response_due_at = NULL, resolution_remaining_minutes = NULL,
                version = t.version + 1, updated_at = now()
           FROM workspaces w WHERE t.id = $1 AND w.id = t.workspace_id`,
        [facts.id, action.reason],
      );
      facts.status = "resolved";
      await systemEvent(tx, workspaceId, facts.id, "ticket.resolved", { resolution_reason: action.reason });
      return { ...action, done: true };
    }
  }
}

/**
 * Loop protection. Counts what automation has really done to this request:
 * the same rule within the hour, and every rule within the day.
 */
async function guard(tx: Tx, ruleId: string, ticketId: string): Promise<boolean> {
  const { rows } = await tx.query<{ rule_recent: number; day_total: number }>(
    `SELECT count(*) FILTER (WHERE rule_id = $1 AND created_at > now() - make_interval(mins => $3))::int AS rule_recent,
            count(*)::int AS day_total
       FROM automation_runs
      WHERE ticket_id = $2 AND outcome = 'applied' AND created_at > now() - interval '24 hours'`,
    [ruleId, ticketId, RULE_REPEAT_MINUTES],
  );
  return rows[0]!.rule_recent === 0 && rows[0]!.day_total < DAILY_RUN_LIMIT;
}

async function record(tx: Tx, workspaceId: string, rule: AutomationRule, ticketId: string, outcome: string, actions: unknown[]): Promise<void> {
  // The version of the rule that ran is kept with the run, so it can be explained after the rule has changed.
  await tx.query(
    `INSERT INTO automation_runs (workspace_id, rule_id, ticket_id, trigger, outcome, actions, rule_version)
     VALUES ($1, $2, $3, $4, $5, $6, (SELECT max(version) FROM automation_rule_versions WHERE rule_id = $2))`, [
    workspaceId,
    rule.id,
    ticketId,
    rule.trigger,
    outcome,
    JSON.stringify(actions),
  ],
  );
}

/** Applies one rule to one request, or records why it did not. Returns false once the request is resolved. */
async function applyRule(tx: Tx, workspaceId: string, rule: AutomationRule, facts: Facts): Promise<void> {
  if (!matches(rule.conditions, facts)) return;
  if (rule.mode === "test") {
    await record(tx, workspaceId, rule, facts.id, "would_apply", rule.actions);
    return;
  }
  if (!(await guard(tx, rule.id, facts.id))) {
    await record(tx, workspaceId, rule, facts.id, "skipped_loop", rule.actions);
    return;
  }
  const done: Done[] = [];
  for (const action of rule.actions) done.push(await carryOut(tx, workspaceId, facts, action));
  await record(tx, workspaceId, rule, facts.id, "applied", done);
  await tx.query(
    `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, actor_id, data) VALUES ($1, $2, 'automation.applied', 'system', NULL, $3)`,
    [workspaceId, facts.id, JSON.stringify({ rule_id: rule.id, name: rule.name })],
  );
}

const RULE_COLUMNS = "id, name, desk, mode, trigger, wait_hours, conditions, actions";

/**
 * Runs the desk's rules for something that has just happened to a request.
 * Call it inside the transaction that made it happen, so the request and what
 * automation did to it are saved together or not at all.
 */
export async function runAutomations(tx: Tx, workspaceId: string, ticketId: string, trigger: Exclude<AutomationTrigger, "waiting_on_customer">): Promise<void> {
  const facts = await factsFor(tx, ticketId);
  if (!facts) return;
  const rules = await tx.query<AutomationRule>(
    `SELECT ${RULE_COLUMNS} FROM automation_rules WHERE enabled AND trigger = $1 AND desk = $2 ORDER BY position, created_at`,
    [trigger, facts.desk],
  );
  for (const rule of rules.rows) await applyRule(tx, workspaceId, rule, facts);
}

/**
 * The worker's sweep: rules about how long the team has waited for a customer.
 * A rule acts once on each wait. If the customer writes and the team answers
 * again, that is a new wait.
 */
export async function runTimedAutomations(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let acted = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    const rules = await withWorkspace(pool, workspaceId, (tx) =>
      tx.query<AutomationRule>(`SELECT ${RULE_COLUMNS} FROM automation_rules WHERE enabled AND trigger = 'waiting_on_customer' ORDER BY position, created_at`),
    );
    for (const rule of rules.rows) {
      const due = await withWorkspace(pool, workspaceId, (tx) =>
        tx.query<{ id: string }>(
          `SELECT t.id
             FROM tickets t
             CROSS JOIN LATERAL (
               SELECT max(m.created_at) FILTER (WHERE m.author_type = 'staff' AND m.visibility = 'public') AS asked,
                      max(m.created_at) FILTER (WHERE m.author_type = 'contact') AS answered
                 FROM messages m WHERE m.ticket_id = t.id
             ) w
            WHERE t.desk = $1 AND t.status = 'open' AND t.waiting_on = 'customer'
              AND w.asked <= now() - make_interval(hours => $2)
              AND NOT EXISTS (
                SELECT 1 FROM automation_runs r
                 WHERE r.rule_id = $3 AND r.ticket_id = t.id AND r.created_at > w.asked)
            ORDER BY w.asked LIMIT 200`,
          [rule.desk, rule.wait_hours, rule.id],
        ),
      );
      // One request, one transaction: a failure on one does not undo the others.
      for (const { id } of due.rows) {
        await withWorkspace(pool, workspaceId, async (tx) => {
          const facts = await factsFor(tx, id);
          if (facts && facts.status === "open") await applyRule(tx, workspaceId, rule, facts);
        });
        acted += 1;
      }
    }
  }
  return acted;
}
