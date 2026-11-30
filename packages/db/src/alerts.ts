import { createHash } from "node:crypto";
import { enqueueJob, JOBS, withWorkspace, type Pool, type Tx } from "./index.ts";

// Alerts: what the API (which receives an application's events) and the worker
// (which escalates, and notices when trouble has gone quiet) share.
//
// One rule runs through all of it: an event is known by its key and acted on
// once, and an alert is moved only by an event newer than the last one that
// moved it. So a retry changes nothing, and a firing event that arrives after
// its own recovery is written into the history as late and changes nothing.

export const SEVERITIES = ["critical", "high", "warning", "info"] as const;
export type Severity = (typeof SEVERITIES)[number];
const RANK: Record<Severity, number> = { critical: 3, high: 2, warning: 1, info: 0 };
export const atLeast = (severity: Severity, floor: Severity | null) => floor === null || RANK[severity] >= RANK[floor];

/** Whatever a sender calls it, as one of ours. */
export function toSeverity(raw: unknown): Severity {
  const word = String(raw ?? "").trim().toLowerCase();
  if (["critical", "crit", "fatal", "emergency", "page", "p1", "sev1"].includes(word)) return "critical";
  if (["high", "error", "major", "p2", "sev2"].includes(word)) return "high";
  if (["info", "informational", "notice", "low", "none", "ok", "p4", "p5"].includes(word)) return "info";
  return "warning";
}

export interface IntegrationRow {
  id: string;
  workspace_id: string;
  kind: "monitoring" | "events";
  name: string;
  default_channel_id: string | null;
  escalate_after_minutes: number | null;
  escalate_to: string | null;
}

/** One thing a sender says about one piece of trouble: it is happening, or it is over. */
export interface AlertSignal {
  fingerprint: string;
  status: "firing" | "resolved";
  /** When, by the sender's clock. */
  at: Date;
  /** What identifies this event, so the same one sent again is known. */
  eventKey: string;
  title: string;
  severity: Severity;
  service?: string | null;
  environment?: string | null;
  labels?: Record<string, unknown>;
  url?: string | null;
  ruleId?: string | null;
  /** Where to post it, when a rule says. Otherwise the app's usual channel. */
  channelId?: string | null;
}

export type SignalOutcome = "accepted" | "duplicate" | "late" | "suppressed";

export const eventKey = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 40);

const clip = (text: string | null | undefined, length: number) => (text ? text.slice(0, length) : null);

interface AlertRow {
  id: string;
  status: "firing" | "resolved";
  title: string;
  severity: Severity;
  last_event_at: Date;
  fired_at: Date;
  suppressed: boolean;
  channel_id: string | null;
  post_id: string | null;
  reopened: number;
  integration_id: string;
}

const ALERT = "id, status, title, severity, last_event_at, fired_at, suppressed, channel_id, post_id::text AS post_id, reopened, integration_id";

/** The channel an app may post this to: the one asked for, if it is one of its channels and still open. */
async function channelFor(tx: Tx, integration: IntegrationRow, asked: string | null | undefined): Promise<string | null> {
  const wanted = asked ?? integration.default_channel_id;
  if (!wanted) return null;
  const { rowCount } = await tx.query(
    `SELECT 1 FROM integration_channels ic JOIN channels c ON c.id = ic.channel_id
      WHERE ic.integration_id = $1 AND ic.channel_id = $2 AND c.archived_at IS NULL`,
    [integration.id, wanted],
  );
  return rowCount ? wanted : null;
}

async function inMaintenance(tx: Tx, integrationId: string, service: string | null | undefined): Promise<boolean> {
  const { rowCount } = await tx.query(
    `SELECT 1 FROM maintenance_windows w
      WHERE w.integration_id = $1 AND now() >= w.starts_at AND now() < w.ends_at
        AND (w.service IS NULL OR lower(w.service) = lower($2))`,
    [integrationId, service ?? ""],
  );
  return (rowCount ?? 0) > 0;
}

/** Writes a line into the alert's conversation, as the app (or as a person, when a person did it). People following the thread are told. */
export async function noteOnAlert(
  tx: Tx,
  alert: { id: string; workspaceId: string; integrationId: string; channelId: string | null; postId: string | null },
  appEvent: string,
  body: string,
  authorId: string | null = null,
  options: { tell?: boolean; viaSlack?: boolean } = {},
): Promise<string | null> {
  if (!alert.channelId || !alert.postId) return null;
  const inserted = await tx.query<{ id: string }>(
    `INSERT INTO channel_posts (workspace_id, channel_id, parent_id, author_membership_id, integration_id, alert_id, app_event, body, via_slack)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id::text AS id`,
    [alert.workspaceId, alert.channelId, alert.postId, authorId, authorId ? null : alert.integrationId, alert.id, appEvent, body.slice(0, 10_000), options.viaSlack === true],
  );
  const id = inserted.rows[0]!.id;
  if (options.tell !== false) {
    await tx.query(
      `SELECT add_activity(f.membership_id, 'reply', $2, $3, NULL, NULL, $4, $5, NULL)
         FROM thread_followers($1) f
         JOIN channels c ON c.id = $4
        WHERE c.visibility = 'workspace' OR EXISTS (SELECT 1 FROM channel_members n WHERE n.channel_id = $4 AND n.membership_id = f.membership_id)`,
      [alert.postId, authorId, `post:${alert.postId}`, alert.channelId, id],
    );
  }
  return id;
}

/** Opens the alert's conversation in its channel: the card everything else hangs from. */
async function openConversation(tx: Tx, workspaceId: string, alert: { id: string; integrationId: string; channelId: string; title: string }): Promise<string> {
  const post = await tx.query<{ id: string }>(
    `INSERT INTO channel_posts (workspace_id, channel_id, integration_id, alert_id, app_event, body)
     VALUES ($1, $2, $3, $4, 'fired', $5) RETURNING id::text AS id`,
    [workspaceId, alert.channelId, alert.integrationId, alert.id, alert.title],
  );
  await tx.query("UPDATE alerts SET post_id = $2 WHERE id = $1", [alert.id, post.rows[0]!.id]);
  return post.rows[0]!.id;
}

/**
 * Applies one signal. Returns what became of it. Everything it does is in the
 * caller's transaction: the alert, its history, the post and the queued
 * notifications are written together or not at all.
 */
export async function applySignal(tx: Tx, integration: IntegrationRow, signal: AlertSignal): Promise<{ outcome: SignalOutcome; alertId: string }> {
  const workspaceId = integration.workspace_id;
  // Two events about the same trouble wait for one another here.
  await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`alert:${integration.id}:${signal.fingerprint}`]);
  const found = await tx.query<AlertRow>(`SELECT ${ALERT} FROM alerts WHERE integration_id = $1 AND fingerprint = $2 FOR UPDATE`, [integration.id, signal.fingerprint]);
  const existing = found.rows[0];
  const title = signal.title.trim().slice(0, 300) || "Alert";
  const labels = JSON.stringify(signal.labels ?? {});

  if (!existing) {
    const suppressed = signal.status === "firing" && (await inMaintenance(tx, integration.id, signal.service));
    const channelId = await channelFor(tx, integration, signal.channelId);
    const created = await tx.query<{ id: string }>(
      `INSERT INTO alerts (workspace_id, integration_id, rule_id, fingerprint, status, title, severity, service, environment, labels, source_url,
                           first_fired_at, fired_at, resolved_at, last_event_at, suppressed, channel_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $12, CASE WHEN $5 = 'resolved' THEN $12::timestamptz END, $12, $13, $14)
       RETURNING id`,
      [workspaceId, integration.id, signal.ruleId ?? null, signal.fingerprint.slice(0, 300), signal.status, title, signal.severity, clip(signal.service, 100),
       clip(signal.environment, 100), labels, clip(signal.url, 2000), signal.at, suppressed, channelId],
    );
    const id = created.rows[0]!.id;
    await tx.query("INSERT INTO alert_events (workspace_id, alert_id, kind, occurred_at, event_key, data) VALUES ($1, $2, $3, $4, $5, $6)", [
      workspaceId, id, signal.status === "firing" ? "fired" : "resolved", signal.at, signal.eventKey, JSON.stringify(suppressed ? { suppressed: true } : {}),
    ]);
    if (!suppressed) {
      if (channelId) await openConversation(tx, workspaceId, { id, integrationId: integration.id, channelId, title });
      await queueSlackForAlert(tx, workspaceId, id, "fired");
    }
    return { outcome: suppressed ? "suppressed" : "accepted", alertId: id };
  }

  const seen = await tx.query("SELECT 1 FROM alert_events WHERE alert_id = $1 AND event_key = $2", [existing.id, signal.eventKey]);
  if (seen.rowCount) return { outcome: "duplicate", alertId: existing.id };

  const record = (kind: string, data: object = {}) =>
    tx.query("INSERT INTO alert_events (workspace_id, alert_id, kind, occurred_at, event_key, data) VALUES ($1, $2, $3, $4, $5, $6)", [
      workspaceId, existing.id, kind, signal.at, signal.eventKey, JSON.stringify(data),
    ]);
  const conversation = { id: existing.id, workspaceId, integrationId: integration.id, channelId: existing.channel_id, postId: existing.post_id };

  // Older than what is already known: it arrived late. It is kept, and changes nothing but how far back the trouble is known to go.
  const late = signal.status === "firing" ? signal.at <= existing.last_event_at : signal.at < existing.last_event_at;
  if (late) {
    await record("late", { status: signal.status });
    if (signal.status === "firing") await tx.query("UPDATE alerts SET first_fired_at = LEAST(first_fired_at, $2) WHERE id = $1", [existing.id, signal.at]);
    return { outcome: "late", alertId: existing.id };
  }

  if (signal.status === "firing" && existing.status === "firing") {
    await record("refired");
    await tx.query(
      `UPDATE alerts SET fired_at = $2, last_event_at = $2, events = events + 1, title = $3, severity = $4, labels = $5,
              service = COALESCE($6, service), environment = COALESCE($7, environment), source_url = COALESCE($8, source_url), updated_at = now()
        WHERE id = $1`,
      [existing.id, signal.at, title, signal.severity, labels, clip(signal.service, 100), clip(signal.environment, 100), clip(signal.url, 2000)],
    );
    return { outcome: "accepted", alertId: existing.id };
  }

  if (signal.status === "firing") {
    // It is back. The same alert, reopened: whoever acknowledged it last time has not acknowledged this.
    const suppressed = await inMaintenance(tx, integration.id, signal.service);
    await record("reopened", suppressed ? { suppressed: true } : {});
    await tx.query(
      `UPDATE alerts SET status = 'firing', fired_at = $2, last_event_at = $2, resolved_at = NULL, acknowledged_at = NULL, acknowledged_by = NULL,
              escalated_at = NULL, suppressed = $3, reopened = reopened + 1, events = events + 1, title = $4, severity = $5, labels = $6, updated_at = now()
        WHERE id = $1`,
      [existing.id, signal.at, suppressed, title, signal.severity, labels],
    );
    if (!suppressed) {
      if (existing.channel_id && !existing.post_id) await openConversation(tx, workspaceId, { id: existing.id, integrationId: integration.id, channelId: existing.channel_id, title });
      else await noteOnAlert(tx, conversation, "reopened", "Firing again.");
      await queueSlackForAlert(tx, workspaceId, existing.id, "reopened");
    }
    return { outcome: suppressed ? "suppressed" : "accepted", alertId: existing.id };
  }

  if (existing.status === "resolved") return { outcome: "duplicate", alertId: existing.id };

  await record("resolved");
  await tx.query("UPDATE alerts SET status = 'resolved', resolved_at = $2, last_event_at = $2, updated_at = now() WHERE id = $1", [existing.id, signal.at]);
  if (!existing.suppressed) {
    await noteOnAlert(tx, conversation, "resolved", "Resolved.");
    await queueSlackForAlert(tx, workspaceId, existing.id, "resolved");
  }
  return { outcome: "accepted", alertId: existing.id };
}

/** A plain message from an app, in one of its channels. */
export async function postAppMessage(tx: Tx, integration: IntegrationRow, text: string, channelId?: string | null, appEvent: "message" | "test" = "message"): Promise<string | null> {
  const channel = await channelFor(tx, integration, channelId);
  if (!channel) return null;
  const post = await tx.query<{ id: string }>(
    "INSERT INTO channel_posts (workspace_id, channel_id, integration_id, app_event, body) VALUES ($1, $2, $3, $4, $5) RETURNING id::text AS id",
    [integration.workspace_id, channel, integration.id, appEvent, text.slice(0, 10_000)],
  );
  return post.rows[0]!.id;
}

// ---- An application's own events, and the rules that count them ------------------------

export interface AppEvent {
  event: string;
  key: string;
  at: Date;
  fields: Record<string, unknown>;
}

interface RuleRow {
  id: string;
  event: string;
  group_by: string[];
  threshold: number;
  window_minutes: number;
  severity: Severity;
  title: string;
  resolve_event: string | null;
  channel_id: string | null;
}

const fill = (template: string, values: Record<string, unknown>) => template.replace(/\{([a-zA-Z0-9_.-]{1,60})\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));

/**
 * Takes in one event. It is kept if a rule counts it, and each rule that
 * counts it is asked whether there are now enough to be an alert.
 */
export async function recordAppEvent(tx: Tx, integration: IntegrationRow, event: AppEvent): Promise<{ outcome: "accepted" | "duplicate" | "ignored"; alertIds: string[] }> {
  const rules = await tx.query<RuleRow>(
    `SELECT id, event, group_by, threshold, window_minutes, severity, title, resolve_event, channel_id
       FROM alert_rules WHERE integration_id = $1 AND enabled AND (event = $2 OR resolve_event = $2) ORDER BY created_at`,
    [integration.id, event.event],
  );
  if (rules.rowCount === 0) return { outcome: "ignored", alertIds: [] };
  const stored = await tx.query<{ id: string }>(
    `INSERT INTO app_events (workspace_id, integration_id, event, event_key, occurred_at, fields)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (integration_id, event_key) DO NOTHING RETURNING id::text AS id`,
    [integration.workspace_id, integration.id, event.event, event.key, event.at, JSON.stringify(event.fields)],
  );
  if (stored.rowCount === 0) return { outcome: "duplicate", alertIds: [] };

  const alertIds: string[] = [];
  for (const rule of rules.rows) {
    const group: Record<string, unknown> = {};
    for (const field of rule.group_by) group[field] = event.fields[field] ?? null;
    const fingerprint = `rule:${rule.id}:${rule.group_by.map((field) => String(group[field] ?? "")).join("|")}`.slice(0, 300);
    const current = await tx.query<{ id: string; status: string }>("SELECT id, status FROM alerts WHERE integration_id = $1 AND fingerprint = $2", [integration.id, fingerprint]);

    if (rule.resolve_event === event.event) {
      if (current.rows[0]?.status !== "firing") continue;
      const done = await applySignal(tx, integration, { fingerprint, status: "resolved", at: event.at, eventKey: `ev:${event.key}`, title: "", severity: rule.severity });
      alertIds.push(done.alertId);
      continue;
    }

    const counted = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app_events
        WHERE integration_id = $1 AND event = $2 AND fields @> $3::jsonb
          AND occurred_at > $4::timestamptz - make_interval(mins => $5) AND occurred_at <= $4`,
      [integration.id, rule.event, JSON.stringify(group), event.at, rule.window_minutes],
    );
    const count = counted.rows[0]!.n;
    if (count < rule.threshold && current.rows[0]?.status !== "firing") continue;
    const applied = await applySignal(tx, integration, {
      fingerprint,
      status: "firing",
      at: event.at,
      eventKey: `ev:${event.key}`,
      title: fill(rule.title, { ...group, count }),
      severity: rule.severity,
      service: typeof event.fields.service === "string" ? event.fields.service : null,
      environment: typeof event.fields.environment === "string" ? event.fields.environment : null,
      labels: { event: rule.event, ...group },
      ruleId: rule.id,
      channelId: rule.channel_id,
    });
    // The events that made it an alert, and each one since, are tied to it: this is what "what triggered this?" shows.
    await tx.query(
      `UPDATE app_events SET alert_id = $1
        WHERE integration_id = $2 AND event = $3 AND fields @> $4::jsonb AND alert_id IS NULL
          AND occurred_at > $5::timestamptz - make_interval(mins => $6)`,
      [applied.alertId, integration.id, rule.event, JSON.stringify(group), event.at, rule.window_minutes],
    );
    alertIds.push(applied.alertId);
  }
  return { outcome: "accepted", alertIds };
}

// ---- Slack: what is queued when an alert changes ------------------------------------------

export interface DeliverSlackPayload {
  workspaceId: string;
  messageId: string;
}

const SLACK_WORDS: Record<string, string> = {
  resolved: ":white_check_mark: Resolved.",
  reopened: ":red_circle: Firing again.",
  acknowledged: ":eyes: Acknowledged",
  escalated: ":rotating_light: Nobody has acknowledged this. Escalated",
};

/**
 * Queues what Slack should be told about an alert, for each Slack channel the
 * workspace routes it to. The first message for an alert in a Slack channel
 * is its own; everything after is a reply under it. Each has a key, so asking
 * twice queues once.
 */
export async function queueSlackForAlert(tx: Tx, workspaceId: string, alertId: string, kind: "fired" | "reopened" | "resolved" | "acknowledged" | "escalated", detail = ""): Promise<number> {
  const connected = await tx.query("SELECT 1 FROM slack_connections WHERE workspace_id = $1", [workspaceId]);
  if (connected.rowCount === 0) return 0;
  const found = await tx.query<{ title: string; severity: Severity; service: string | null; environment: string | null; integration_id: string; reopened: number; app: string }>(
    `SELECT a.title, a.severity, a.service, a.environment, a.integration_id, a.reopened, i.name AS app
       FROM alerts a JOIN integrations i ON i.id = a.integration_id WHERE a.id = $1`,
    [alertId],
  );
  const alert = found.rows[0];
  if (!alert) return 0;
  const routes = await tx.query<{ slack_channel_id: string; min_severity: Severity | null }>(
    `SELECT DISTINCT slack_channel_id, min_severity FROM slack_routes
      WHERE event = 'alert' AND enabled AND (integration_id IS NULL OR integration_id = $1)`,
    [alert.integration_id],
  );
  let queued = 0;
  const channels = new Set(routes.rows.filter((route) => atLeast(alert.severity, route.min_severity)).map((route) => route.slack_channel_id));
  for (const channel of channels) {
    const root = await tx.query<{ id: string }>("SELECT id::text AS id FROM slack_messages WHERE dedupe_key = $1", [`alert:${alertId}:root:${channel}`]);
    const about = [alert.service, alert.environment].filter(Boolean).join(" · ");
    const first = `*${alert.severity.toUpperCase()}* ${alert.title}${about ? `\n${about}` : ""}\n_${alert.app}_`;
    const isRoot = !root.rows[0];
    // Nothing to hang an update from: the alert was never announced here (it began before the route did). Announce it as it is now.
    const text = isRoot ? (kind === "resolved" ? `${first}\n:white_check_mark: Resolved.` : first) : `${SLACK_WORDS[kind] ?? first}${detail ? ` ${detail}` : ""}`;
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO slack_messages (workspace_id, dedupe_key, kind, alert_id, slack_channel_id, root_id, text)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (workspace_id, dedupe_key) DO NOTHING RETURNING id::text AS id`,
      [workspaceId, isRoot ? `alert:${alertId}:root:${channel}` : `alert:${alertId}:${kind}:${alert.reopened}:${channel}`, isRoot ? "alert" : `alert.${kind}`, alertId, channel, root.rows[0]?.id ?? null, text],
    );
    if (inserted.rows[0]) {
      await enqueueJob(tx, JOBS.deliverSlack, { workspaceId, messageId: inserted.rows[0].id } satisfies DeliverSlackPayload);
      queued += 1;
    }
  }
  return queued;
}

/** Queues a message about an incident for each Slack channel incidents are routed to. */
export async function queueSlackForIncident(tx: Tx, workspaceId: string, incidentId: string, key: string, text: string): Promise<number> {
  const connected = await tx.query("SELECT 1 FROM slack_connections WHERE workspace_id = $1", [workspaceId]);
  if (connected.rowCount === 0) return 0;
  const routes = await tx.query<{ slack_channel_id: string }>("SELECT DISTINCT slack_channel_id FROM slack_routes WHERE event = 'incident' AND enabled");
  let queued = 0;
  for (const { slack_channel_id: channel } of routes.rows) {
    const root = await tx.query<{ id: string }>("SELECT id::text AS id FROM slack_messages WHERE dedupe_key = $1", [`incident:${incidentId}:root:${channel}`]);
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO slack_messages (workspace_id, dedupe_key, kind, incident_id, slack_channel_id, root_id, text)
       VALUES ($1, $2, 'incident', $3, $4, $5, $6) ON CONFLICT (workspace_id, dedupe_key) DO NOTHING RETURNING id::text AS id`,
      [workspaceId, root.rows[0] ? `incident:${incidentId}:${key}:${channel}` : `incident:${incidentId}:root:${channel}`, incidentId, channel, root.rows[0]?.id ?? null, text.slice(0, 3000)],
    );
    if (inserted.rows[0]) {
      await enqueueJob(tx, JOBS.deliverSlack, { workspaceId, messageId: inserted.rows[0].id } satisfies DeliverSlackPayload);
      queued += 1;
    }
  }
  return queued;
}

// ---- What the worker does every minute ------------------------------------------------------

/**
 * Looks after alerts nobody is sending events about: escalates the ones left
 * unacknowledged, resolves the ones whose trouble has gone quiet, announces
 * the ones still firing when planned work ends, and forgets what is no longer
 * needed. Returns how many alerts it changed.
 */
export async function tendAlerts(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspaces_with_integrations() AS id");
  let changed = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    changed += await withWorkspace(pool, workspaceId, async (tx) => {
      let touched = 0;

      // Left unacknowledged for too long.
      const waiting = await tx.query<{ id: string; integration_id: string; channel_id: string | null; post_id: string | null; minutes: number; target: string | null; target_name: string | null }>(
        `SELECT a.id, a.integration_id, a.channel_id, a.post_id::text AS post_id, i.escalate_after_minutes AS minutes, who.id AS target, who.display_name AS target_name
           FROM alerts a
           JOIN integrations i ON i.id = a.integration_id
           LEFT JOIN channels c ON c.id = a.channel_id
           LEFT JOIN teams t ON t.id = c.team_id
           LEFT JOIN staff_memberships who ON who.id = COALESCE(i.escalate_to, t.lead_id) AND who.deactivated_at IS NULL
          WHERE a.status = 'firing' AND NOT a.suppressed AND a.acknowledged_at IS NULL AND a.escalated_at IS NULL
            AND i.escalation_policy_id IS NULL
            AND i.escalate_after_minutes IS NOT NULL AND a.fired_at <= now() - make_interval(mins => i.escalate_after_minutes)
          FOR UPDATE OF a SKIP LOCKED`,
      );
      for (const alert of waiting.rows) {
        await tx.query("UPDATE alerts SET escalated_at = now(), updated_at = now() WHERE id = $1", [alert.id]);
        await tx.query("INSERT INTO alert_events (workspace_id, alert_id, kind, data) VALUES ($1, $2, 'escalated', $3)", [
          workspaceId, alert.id, JSON.stringify({ after_minutes: alert.minutes, to: alert.target_name }),
        ]);
        if (alert.target) await tx.query("SELECT add_alert_activity($1, 'escalation', NULL, $2)", [alert.target, alert.id]);
        const words = `Nobody has acknowledged this in ${alert.minutes} minute${alert.minutes === 1 ? "" : "s"}.${alert.target_name ? ` Escalated to ${alert.target_name}.` : ""}`;
        await noteOnAlert(tx, { id: alert.id, workspaceId, integrationId: alert.integration_id, channelId: alert.channel_id, postId: alert.post_id }, "escalated", words);
        await queueSlackForAlert(tx, workspaceId, alert.id, "escalated", alert.target_name ? `to ${alert.target_name}.` : "");
        touched += 1;
      }

      // An app with a chain: each step whose time has come pages its person, once, until someone acknowledges.
      const due = await tx.query<{
        id: string; integration_id: string; channel_id: string | null; post_id: string | null;
        position: number; after_minutes: number; schedule_id: string | null; schedule_name: string | null; target: string | null; target_name: string | null;
      }>(
        `SELECT a.id, a.integration_id, a.channel_id, a.post_id::text AS post_id,
                s.position, s.after_minutes, COALESCE(s.schedule_id, sun.schedule_id) AS schedule_id,
                -- A step over several rotas names the one that answered, or all of them when none had anyone on.
                COALESCE(sch.name, (SELECT string_agg(o.name, ' or ' ORDER BY array_position(s.schedule_ids, o.id)) FROM oncall_schedules o WHERE o.id = ANY (s.schedule_ids))) AS schedule_name,
                who.id AS target, who.display_name AS target_name
           FROM alerts a
           JOIN integrations i ON i.id = a.integration_id
           JOIN escalation_steps s ON s.policy_id = i.escalation_policy_id
           -- Follow the sun: of several rotas, whoever is on call now in the first that has someone.
           LEFT JOIN LATERAL oncall_first(s.schedule_ids) sun ON s.schedule_ids IS NOT NULL
           LEFT JOIN oncall_schedules sch ON sch.id = COALESCE(s.schedule_id, sun.schedule_id)
           LEFT JOIN staff_memberships who ON who.id = COALESCE(s.membership_id, oncall_at(s.schedule_id), sun.membership_id) AND who.deactivated_at IS NULL
          WHERE a.status = 'firing' AND NOT a.suppressed AND a.acknowledged_at IS NULL
            AND a.fired_at <= now() - make_interval(mins => s.after_minutes)
            AND NOT EXISTS (SELECT 1 FROM alert_pages p WHERE p.alert_id = a.id AND p.fired_at = a.fired_at AND p.position = s.position)
          ORDER BY a.id, s.position
          FOR UPDATE OF a SKIP LOCKED`,
      );
      for (const page of due.rows) {
        const taken = await tx.query(
          // The firing's own timestamp is copied inside the database: read into JavaScript and back it would lose its microseconds and never match again.
          "INSERT INTO alert_pages (workspace_id, alert_id, fired_at, position, membership_id, schedule_id) SELECT $1, a.id, a.fired_at, $3, $4, $5 FROM alerts a WHERE a.id = $2 ON CONFLICT DO NOTHING",
          [workspaceId, page.id, page.position, page.target, page.schedule_id],
        );
        if (taken.rowCount === 0) continue;
        if (page.after_minutes > 0) await tx.query("UPDATE alerts SET escalated_at = COALESCE(escalated_at, now()), updated_at = now() WHERE id = $1", [page.id]);
        await tx.query("INSERT INTO alert_events (workspace_id, alert_id, kind, data) VALUES ($1, $2, 'escalated', $3)", [
          workspaceId, page.id, JSON.stringify({ step: page.position, after_minutes: page.after_minutes, to: page.target_name, on_call_for: page.schedule_name }),
        ]);
        if (page.target) await tx.query("SELECT add_alert_activity($1, 'escalation', NULL, $2)", [page.target, page.id]);
        const whom = page.target_name ? `${page.target_name}${page.schedule_name ? `, on call for ${page.schedule_name}` : ""}` : null;
        const words =
          (page.after_minutes > 0 ? `Nobody has acknowledged this in ${page.after_minutes} minute${page.after_minutes === 1 ? "" : "s"}. ` : "") +
          (whom ? `Paged ${whom}.` : `Nobody is on call for ${page.schedule_name ?? "this step"}, so nobody was paged.`);
        await noteOnAlert(tx, { id: page.id, workspaceId, integrationId: page.integration_id, channelId: page.channel_id, postId: page.post_id }, "escalated", words);
        if (page.after_minutes > 0) await queueSlackForAlert(tx, workspaceId, page.id, "escalated", page.target_name ? `to ${page.target_name}.` : "");
        touched += 1;
      }

      // A rule's alert whose event has stopped coming.
      const quiet = await tx.query<IntegrationRow & { fingerprint: string; severity: Severity; fired_at: Date; reopened: number }>(
        `SELECT i.id, i.workspace_id, i.kind, i.name, i.default_channel_id, i.escalate_after_minutes, i.escalate_to,
                a.fingerprint, a.severity, a.fired_at, a.reopened
           FROM alerts a JOIN alert_rules r ON r.id = a.rule_id JOIN integrations i ON i.id = a.integration_id
          WHERE a.status = 'firing' AND r.quiet_minutes IS NOT NULL AND a.last_event_at <= now() - make_interval(mins => r.quiet_minutes)`,
      );
      for (const alert of quiet.rows) {
        const done = await applySignal(tx, alert, { fingerprint: alert.fingerprint, status: "resolved", at: new Date(), eventKey: `quiet:${alert.reopened}:${alert.fired_at.toISOString()}`, title: "", severity: alert.severity });
        if (done.outcome === "accepted") touched += 1;
      }

      // Still firing now that planned work is over: this is when people are told.
      const held = await tx.query<{ id: string; integration_id: string; channel_id: string | null; post_id: string | null; title: string }>(
        `SELECT a.id, a.integration_id, a.channel_id, a.post_id::text AS post_id, a.title FROM alerts a
          WHERE a.status = 'firing' AND a.suppressed
            AND NOT EXISTS (SELECT 1 FROM maintenance_windows w WHERE w.integration_id = a.integration_id AND now() >= w.starts_at AND now() < w.ends_at
                               AND (w.service IS NULL OR lower(w.service) = lower(COALESCE(a.service, ''))))
          FOR UPDATE OF a SKIP LOCKED`,
      );
      for (const alert of held.rows) {
        await tx.query("UPDATE alerts SET suppressed = false, fired_at = now(), updated_at = now() WHERE id = $1", [alert.id]);
        await tx.query("INSERT INTO alert_events (workspace_id, alert_id, kind, data) VALUES ($1, $2, 'announced', '{}')", [workspaceId, alert.id]);
        if (alert.channel_id && !alert.post_id) await openConversation(tx, workspaceId, { id: alert.id, integrationId: alert.integration_id, channelId: alert.channel_id, title: alert.title });
        await queueSlackForAlert(tx, workspaceId, alert.id, "fired");
        touched += 1;
      }

      // What is no longer needed: what was sent (kept thirty days), events no rule turned into an alert, and Slack's receipts.
      await tx.query("UPDATE integration_deliveries SET payload = NULL WHERE payload IS NOT NULL AND received_at < now() - interval '30 days'");
      await tx.query("DELETE FROM integration_deliveries WHERE received_at < now() - interval '90 days'");
      await tx.query("DELETE FROM app_events WHERE alert_id IS NULL AND received_at < now() - interval '2 days'");
      await tx.query("DELETE FROM slack_inbound WHERE received_at < now() - interval '2 days'");
      return touched;
    });
  }
  return changed;
}
