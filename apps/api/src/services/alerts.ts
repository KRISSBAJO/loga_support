import {
  applySignal,
  eventKey,
  noteOnAlert,
  postAppMessage,
  queueSlackForAlert,
  recordAppEvent,
  toSeverity,
  withWorkspace,
  type AlertSignal,
  type IntegrationRow,
  type Pool,
  type Tx,
} from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import type { Viewer } from "./channels.ts";

// Alerts, from the two sides that touch them.
//
// An application sends events (`receive`). What it sends is read into signals
// ("this is happening", "this is over"), events for rules to count, or plain
// messages; each is applied, and the request is written down with what became
// of it, so it can be looked at and sent again.
//
// The team works the alerts that result: acknowledges them, takes them, closes
// them, and makes an incident of the ones that need one. All of that runs as
// the person, so an alert posted to a private channel is theirs to work only
// if the channel is theirs to read.

const notFound = () => new DomainError(404, "alert_not_found", "That alert does not exist.");

// ---- Reading what an application sent -------------------------------------------------------

type Item = { type: "signal"; signal: AlertSignal } | { type: "event"; event: string; key: string; at: Date; fields: Record<string, unknown> } | { type: "message"; text: string; channel?: string };

const MAX_ITEMS = 200;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, length = 300): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, length) : typeof value === "number" ? String(value) : null);

function when(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const date = new Date(typeof value === "number" && value < 1e11 ? value * 1000 : value);
  // Alertmanager writes "no end yet" as the year 1.
  return Number.isNaN(date.getTime()) || date.getUTCFullYear() < 2000 ? null : date;
}

const link = (value: unknown): string | null => (typeof value === "string" && /^https?:\/\/\S{1,1900}$/i.test(value) ? value : null);

/** Labels as short text, a bounded number of them: this is shown to people, not kept as a record of the sender's system. */
function tidyLabels(...sources: unknown[]): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const source of sources) {
    if (!isObject(source)) continue;
    for (const [name, value] of Object.entries(source)) {
      if (Object.keys(labels).length >= 40) return labels;
      if (value === null || typeof value === "object") continue;
      labels[name.slice(0, 80)] = String(value).slice(0, 500);
    }
  }
  return labels;
}

const stable = (value: unknown): string =>
  isObject(value) ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}` : Array.isArray(value) ? `[${value.map(stable).join(",")}]` : JSON.stringify(value ?? null);

/** One alert as Grafana and Alertmanager send it. */
function fromMonitoring(alert: Record<string, unknown>, fallbackUrl: unknown): Item {
  const labels = isObject(alert.labels) ? alert.labels : {};
  const notes = isObject(alert.annotations) ? alert.annotations : {};
  const status = String(alert.status ?? "firing").toLowerCase() === "resolved" ? "resolved" : "firing";
  const fingerprint = text(alert.fingerprint, 200) ?? eventKey(stable(labels));
  const at = (status === "resolved" ? when(alert.endsAt) : when(alert.startsAt)) ?? new Date();
  return {
    type: "signal",
    signal: {
      fingerprint,
      status,
      at,
      eventKey: eventKey(fingerprint, status, at.toISOString()),
      title: text(notes.summary) ?? text(labels.alertname) ?? text(notes.description) ?? "Alert",
      severity: toSeverity(labels.severity ?? labels.priority),
      service: text(labels.service, 100) ?? text(labels.job, 100) ?? text(labels.app, 100),
      environment: text(labels.environment, 100) ?? text(labels.env, 100),
      labels: tidyLabels(labels, notes.description ? { description: notes.description } : null, typeof alert.valueString === "string" ? { values: alert.valueString } : null),
      url: link(alert.generatorURL) ?? link(alert.panelURL) ?? link(alert.dashboardURL) ?? link(fallbackUrl),
    },
  };
}

/** Our own plain form: { status, key, title, severity, service, environment, occurred_at, labels, url }. */
function fromPlainSignal(body: Record<string, unknown>): Item | null {
  const status = String(body.status ?? "").toLowerCase();
  const key = text(body.key, 200);
  if (!key || !["firing", "resolved", "ok", "recovered"].includes(status)) return null;
  const state = status === "firing" ? "firing" : "resolved";
  const at = when(body.occurred_at) ?? new Date();
  return {
    type: "signal",
    signal: {
      fingerprint: key,
      status: state,
      at,
      // Without a time from the sender there is nothing to tell two sendings apart by but what they say.
      eventKey: body.occurred_at ? eventKey(key, state, at.toISOString()) : eventKey(key, state, stable(body)),
      title: text(body.title) ?? key,
      severity: toSeverity(body.severity),
      service: text(body.service, 100),
      environment: text(body.environment, 100),
      labels: tidyLabels(body.labels),
      url: link(body.url),
    },
  };
}

const at = (source: unknown, path: unknown, fallback: string): unknown => {
  let value: unknown = source;
  for (const part of String(typeof path === "string" && path ? path : fallback).split(".")) value = isObject(value) ? value[part] : undefined;
  return value;
};

interface Source extends IntegrationRow {
  allowed_events: string[];
  allowed_fields: string[];
  mapping: Record<string, unknown>;
  disabled_at: Date | null;
}

/** Everything one request holds, or a sentence saying why it could not be read. */
function read(source: Source, body: unknown): Item[] | string {
  if (!isObject(body) && !Array.isArray(body)) return "Send a JSON object.";
  if (isObject(body) && Array.isArray(body.alerts)) {
    const alerts = body.alerts.filter(isObject);
    if (alerts.length === 0) return "The request held no alerts.";
    return alerts.slice(0, MAX_ITEMS).map((alert) => fromMonitoring(alert, body.externalURL));
  }
  const entries = Array.isArray(body) ? body : Array.isArray(body.events) ? body.events : [body];
  const items: Item[] = [];
  for (const entry of entries.slice(0, MAX_ITEMS)) {
    if (!isObject(entry)) continue;
    const plain = fromPlainSignal(entry);
    if (plain) {
      items.push(plain);
      continue;
    }
    const name = text(at(entry, source.mapping.event, "event"), 100);
    if (!name) {
      const words = text(entry.text, 10_000);
      if (words) items.push({ type: "message", text: words, ...(typeof entry.channel === "string" ? { channel: entry.channel } : {}) });
      continue;
    }
    const given = at(entry, source.mapping.fields, "fields");
    const all = isObject(given) ? given : entry;
    const fields: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(all)) {
      if (Object.keys(fields).length >= 40) break;
      if (value === null || typeof value === "object") continue;
      if (source.allowed_fields.length > 0 ? !source.allowed_fields.includes(field) : all === entry && ["event", "id", "occurred_at"].includes(field)) continue;
      fields[field.slice(0, 80)] = typeof value === "string" ? value.slice(0, 500) : value;
    }
    const id = text(at(entry, source.mapping.id, "id"), 200);
    const time = at(entry, source.mapping.occurred_at, "occurred_at");
    items.push({ type: "event", event: name, key: id ? `id:${id}` : eventKey(stable(entry)), at: when(time) ?? new Date(), fields });
  }
  return items.length > 0 ? items : "Nothing in the request could be read as an alert, an event or a message.";
}

const ORDER = ["accepted", "suppressed", "late", "duplicate", "ignored"] as const;
type Outcome = (typeof ORDER)[number];

export interface Received {
  delivery_id: string;
  outcome: Outcome | "rejected";
  detail: string | null;
  results: { what: string; outcome: string; alert_id?: string }[];
}

const SOURCE = "id, workspace_id, kind, name, default_channel_id, escalate_after_minutes, escalate_to, allowed_events, allowed_fields, mapping, disabled_at";

/**
 * Takes in one request from an application. Whatever happens is written to its
 * delivery history. A request that cannot be read is recorded and refused; a
 * request that was already had, or arrives late, is recorded and accepted,
 * because the sender has nothing to mend and should not keep trying.
 */
export async function receive(pool: Pool, where: { workspaceId: string; integrationId: string }, body: unknown, replay?: { of: string; by: string }): Promise<Received> {
  const done = await withWorkspace(
    pool,
    where.workspaceId,
    async (tx): Promise<Received | { rejected: string }> => {
      const found = await tx.query<Source>(`SELECT ${SOURCE} FROM integrations WHERE id = $1`, [where.integrationId]);
      const source = found.rows[0];
      if (!source) throw new DomainError(404, "not_found", "That app is not connected.");
      if (source.disabled_at) return { rejected: "This app is turned off." };
      const items = read(source, body);
      if (typeof items === "string") return { rejected: items };

      const results: Received["results"] = [];
      for (const item of items) {
        if (item.type === "signal") {
          const applied = await applySignal(tx, source, item.signal);
          results.push({ what: `${item.signal.status}: ${item.signal.title}`.slice(0, 200), outcome: applied.outcome, alert_id: applied.alertId });
        } else if (item.type === "event") {
          if (source.allowed_events.length > 0 && !source.allowed_events.includes(item.event)) {
            results.push({ what: item.event, outcome: "ignored" });
            continue;
          }
          const recorded = await recordAppEvent(tx, source, item);
          results.push({ what: item.event, outcome: recorded.outcome, ...(recorded.alertIds[0] ? { alert_id: recorded.alertIds[0] } : {}) });
        } else {
          let channelId: string | null = null;
          if (item.channel) {
            const named = await tx.query<{ id: string }>("SELECT id FROM channels WHERE name = $1 AND archived_at IS NULL", [item.channel.replace(/^#/, "").toLowerCase()]);
            channelId = named.rows[0]?.id ?? "00000000-0000-0000-0000-000000000000";
          }
          const posted = await postAppMessage(tx, source, item.text, channelId);
          results.push({ what: "message", outcome: posted ? "accepted" : "ignored" });
        }
      }
      const outcome = ORDER.find((candidate) => results.some((result) => result.outcome === candidate)) ?? "ignored";
      const detail = outcome === "ignored" ? (results.some((result) => result.what === "message") ? "This app has no channel it may post that to." : "No rule counts this event, or it is not one of the events this app may send.") : null;
      const kept = await tx.query<{ id: string }>(
        `INSERT INTO integration_deliveries (workspace_id, integration_id, outcome, detail, results, payload, replay_of, replayed_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::text AS id`,
        [where.workspaceId, source.id, outcome, detail, JSON.stringify(results), JSON.stringify(body), replay?.of ?? null, replay?.by ?? null],
      );
      await tx.query("UPDATE integrations SET last_success_at = now() WHERE id = $1", [source.id]);
      return { delivery_id: kept.rows[0]!.id, outcome, detail, results };
    },
    { unscoped: true },
  );
  if (!("rejected" in done)) return done;
  // Written apart from the work, which was not done.
  const kept = await withWorkspace(
    pool,
    where.workspaceId,
    async (tx) => {
      const row = await tx.query<{ id: string }>(
        `INSERT INTO integration_deliveries (workspace_id, integration_id, outcome, detail, payload, replay_of, replayed_by)
         VALUES ($1, $2, 'rejected', $3, $4, $5, $6) RETURNING id::text AS id`,
        [where.workspaceId, where.integrationId, done.rejected, isObject(body) || Array.isArray(body) ? JSON.stringify(body) : null, replay?.of ?? null, replay?.by ?? null],
      );
      await tx.query("UPDATE integrations SET last_failure_at = now(), last_failure = $2 WHERE id = $1", [where.integrationId, done.rejected]);
      return row.rows[0]!.id;
    },
    { unscoped: true },
  );
  return { delivery_id: kept, outcome: "rejected", detail: done.rejected, results: [] };
}

// ---- Working alerts --------------------------------------------------------------------------

const CARD = `a.id, a.status, a.title, a.severity, a.service, a.environment, a.labels, a.source_url, a.first_fired_at, a.fired_at, a.resolved_at,
  a.acknowledged_at, ack.display_name AS acknowledged_by, a.owner_id, own.display_name AS owner_name, a.suppressed, a.escalated_at, a.events, a.reopened,
  a.channel_id, c.name AS channel_name, a.post_id::text AS post_id, a.incident_id, a.updated_at,
  json_build_object('id', i.id, 'name', i.name, 'icon', i.icon) AS app,
  (SELECT count(*)::int FROM channel_posts r WHERE r.parent_id = a.post_id AND r.deleted_at IS NULL) AS replies`;
const FROM_ALERTS = `FROM alerts a
  JOIN integrations i ON i.id = a.integration_id
  LEFT JOIN channels c ON c.id = a.channel_id
  LEFT JOIN staff_memberships ack ON ack.id = a.acknowledged_by
  LEFT JOIN staff_memberships own ON own.id = a.owner_id`;

export const ALERT_STATES = ["open", "unacknowledged", "mine", "resolved", "suppressed", "all"] as const;
export type AlertState = (typeof ALERT_STATES)[number];

export async function listAlerts(tx: Tx, viewer: Viewer, options: { state?: AlertState | undefined; integrationId?: string | undefined; limit?: number | undefined } = {}) {
  const state = options.state ?? "open";
  const { rows } = await tx.query(
    `SELECT ${CARD} ${FROM_ALERTS}
      WHERE ($2::uuid IS NULL OR a.integration_id = $2)
        AND CASE $1
              WHEN 'open' THEN a.status = 'firing' AND NOT a.suppressed
              WHEN 'unacknowledged' THEN a.status = 'firing' AND NOT a.suppressed AND a.acknowledged_at IS NULL
              WHEN 'mine' THEN a.owner_id = $3 AND a.status = 'firing'
              WHEN 'resolved' THEN a.status = 'resolved'
              WHEN 'suppressed' THEN a.suppressed AND a.status = 'firing'
              ELSE true END
      ORDER BY (a.status = 'resolved'), CASE a.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, a.fired_at DESC
      LIMIT $4`,
    [state, options.integrationId ?? null, viewer.membershipId, Math.min(200, Math.max(1, options.limit ?? 100))],
  );
  return rows;
}

/** How many alerts are firing with nobody on them: the number beside "Alerts". */
export async function unacknowledgedAlerts(tx: Tx): Promise<number> {
  const { rows } = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM alerts WHERE status = 'firing' AND NOT suppressed AND acknowledged_at IS NULL");
  return rows[0]!.n;
}

/** The cards for some alerts, as this person may see them. Used where a post is an alert's conversation. */
export async function alertCards(tx: Tx, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  if (ids.length === 0) return new Map();
  const { rows } = await tx.query<{ id: string }>(`SELECT ${CARD} ${FROM_ALERTS} WHERE a.id = ANY ($1::uuid[])`, [ids]);
  return new Map(rows.map((row) => [row.id, row]));
}

export async function getAlert(tx: Tx, id: string) {
  const found = await tx.query(`SELECT ${CARD}, a.fingerprint, r.name AS rule_name ${FROM_ALERTS} LEFT JOIN alert_rules r ON r.id = a.rule_id WHERE a.id = $1`, [id]);
  if (!found.rows[0]) throw notFound();
  const history = await tx.query(
    `SELECT e.id::text AS id, e.kind, e.occurred_at, e.created_at, e.data, m.display_name AS actor
       FROM alert_events e LEFT JOIN staff_memberships m ON m.id = e.actor_id
      WHERE e.alert_id = $1 ORDER BY e.id DESC LIMIT 200`,
    [id],
  );
  const triggers = await tx.query("SELECT id::text AS id, event, occurred_at, fields FROM app_events WHERE alert_id = $1 ORDER BY occurred_at DESC LIMIT 100", [id]);
  const incident = await tx.query("SELECT i.id, i.title, i.status FROM incidents i JOIN alerts a ON a.incident_id = i.id WHERE a.id = $1", [id]);
  return { ...found.rows[0], history: history.rows, triggers: triggers.rows, incident: incident.rows[0] ?? null };
}

interface Held {
  id: string;
  status: "firing" | "resolved";
  integration_id: string;
  channel_id: string | null;
  post_id: string | null;
  acknowledged_at: Date | null;
  owner_id: string | null;
  incident_id: string | null;
  title: string;
  channel_visibility: string | null;
}

async function hold(tx: Tx, id: string): Promise<Held> {
  const { rows } = await tx.query<Held>(
    `SELECT a.id, a.status, a.integration_id, a.channel_id, a.post_id::text AS post_id, a.acknowledged_at, a.owner_id, a.incident_id, a.title,
            (SELECT c.visibility FROM channels c WHERE c.id = a.channel_id) AS channel_visibility
       FROM alerts a WHERE a.id = $1 FOR UPDATE OF a`,
    [id],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

const conversation = (viewer: { workspaceId: string }, alert: Held) => ({ id: alert.id, workspaceId: viewer.workspaceId, integrationId: alert.integration_id, channelId: alert.channel_id, postId: alert.post_id });
const happened = (tx: Tx, viewer: { workspaceId: string; membershipId: string }, alertId: string, kind: string, data: object = {}) =>
  tx.query("INSERT INTO alert_events (workspace_id, alert_id, kind, actor_id, data) VALUES ($1, $2, $3, $4, $5)", [viewer.workspaceId, alertId, kind, viewer.membershipId, JSON.stringify(data)]);

type Actor = { workspaceId: string; membershipId: string; displayName?: string };

/** Says "I have seen this and I am on it", or takes that back. Doing it twice is doing it once. */
export async function acknowledgeAlert(tx: Tx, actor: Actor, id: string, acknowledged: boolean, options: { viaSlack?: boolean } = {}): Promise<void> {
  const alert = await hold(tx, id);
  if (acknowledged === (alert.acknowledged_at !== null)) return;
  if (acknowledged && alert.status !== "firing") throw new DomainError(409, "alert_resolved", "This alert is already resolved.");
  await tx.query("UPDATE alerts SET acknowledged_at = CASE WHEN $2 THEN now() END, acknowledged_by = CASE WHEN $2 THEN $3::uuid END, updated_at = now() WHERE id = $1", [id, acknowledged, actor.membershipId]);
  await happened(tx, actor, id, acknowledged ? "acknowledged" : "unacknowledged", options.viaSlack ? { via: "slack" } : {});
  if (acknowledged) {
    await noteOnAlert(tx, conversation(actor, alert), "acknowledged", options.viaSlack ? "Acknowledged, from Slack." : "Acknowledged.", actor.membershipId, { viaSlack: options.viaSlack === true });
    const name = actor.displayName ?? (await tx.query<{ display_name: string }>("SELECT display_name FROM staff_memberships WHERE id = $1", [actor.membershipId])).rows[0]?.display_name ?? "";
    await queueSlackForAlert(tx, actor.workspaceId, id, "acknowledged", name ? `by ${name}.` : "");
  }
}

/** Gives the alert an owner, or takes it away. The owner is told in their Activity, by a line that leads to this alert. */
export async function assignAlert(tx: Tx, viewer: Viewer, id: string, membershipId: string | null): Promise<void> {
  const alert = await hold(tx, id);
  if (membershipId === alert.owner_id) return;
  let name: string | null = null;
  if (membershipId) {
    const person = await tx.query<{ display_name: string; can_read: boolean }>(
      `SELECT m.display_name,
              ($2::uuid IS NULL OR $3 = 'workspace' OR EXISTS (SELECT 1 FROM channel_members n WHERE n.channel_id = $2 AND n.membership_id = m.id)) AS can_read
         FROM staff_memberships m WHERE m.id = $1 AND m.deactivated_at IS NULL AND NOT m.demo_visitor`,
      [membershipId, alert.channel_id, alert.channel_visibility],
    );
    if (!person.rows[0]) throw new DomainError(422, "unknown_member", "That person is not on the team.");
    // Owning it must not be the way someone gets to read a private channel.
    if (!person.rows[0].can_read) throw new DomainError(422, "cannot_see_alert", "That person is not in the private channel this alert is posted to. Add them to the channel first.");
    name = person.rows[0].display_name;
  }
  await tx.query("UPDATE alerts SET owner_id = $2, updated_at = now() WHERE id = $1", [id, membershipId]);
  await happened(tx, viewer, id, "assigned", { to: name });
  if (membershipId) {
    await tx.query("SELECT add_alert_activity($1, 'assigned', $2, $3)", [membershipId, viewer.membershipId, id]);
    await noteOnAlert(tx, conversation(viewer, alert), "assigned", membershipId === viewer.membershipId ? "Took this." : `Assigned to ${name}.`, viewer.membershipId, { tell: false });
  }
}

/** Closes an alert by hand, when the sender will not say it is over. If the sender says it is happening again, it reopens. */
export async function closeAlert(tx: Tx, viewer: Viewer, id: string): Promise<void> {
  const alert = await hold(tx, id);
  if (alert.status === "resolved") return;
  await tx.query("UPDATE alerts SET status = 'resolved', resolved_at = now(), last_event_at = now(), suppressed = false, updated_at = now() WHERE id = $1", [id]);
  await happened(tx, viewer, id, "closed");
  await noteOnAlert(tx, conversation(viewer, alert), "resolved", "Closed by hand.", viewer.membershipId);
  await queueSlackForAlert(tx, viewer.workspaceId, id, "resolved");
}

/** Ties an alert to an incident, and says so in the alert's conversation with a pointer to it. */
export async function linkAlertToIncident(tx: Tx, viewer: Viewer, id: string, incidentId: string): Promise<void> {
  const alert = await hold(tx, id);
  if (alert.incident_id === incidentId) return;
  if (alert.incident_id) throw new DomainError(409, "already_linked", "This alert is already part of an incident.");
  const incident = await tx.query<{ title: string }>("SELECT title FROM incidents WHERE id = $1", [incidentId]);
  if (!incident.rows[0]) throw new DomainError(404, "incident_not_found", "That incident does not exist.");
  await tx.query("UPDATE alerts SET incident_id = $2, updated_at = now() WHERE id = $1", [id, incidentId]);
  await happened(tx, viewer, id, "incident", { incident_id: incidentId, title: incident.rows[0].title });
  const note = await noteOnAlert(tx, conversation(viewer, alert), "incident", "Linked to an incident.", viewer.membershipId, { tell: false });
  // Only the pointer: whether a reader sees the incident's name is decided when they read.
  if (note) await tx.query("UPDATE channel_posts SET incident_id = $2 WHERE id = $1", [note, incidentId]);
}
