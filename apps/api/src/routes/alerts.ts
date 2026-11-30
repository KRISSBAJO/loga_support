import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { SEVERITIES, withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError, unauthorized } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";
import { hashToken } from "../lib/secrets.ts";
import { acknowledgeAlert, ALERT_STATES, assignAlert, closeAlert, getAlert, linkAlertToIncident, listAlerts, receive, unacknowledgedAlerts } from "../services/alerts.ts";
import type { Viewer } from "../services/channels.ts";
import { getIncident, incidentFromAlert } from "../services/incidents.ts";
import {
  addMaintenance,
  createIntegration,
  endMaintenance,
  getDelivery,
  getIntegration,
  ICONS,
  listDeliveries,
  listIntegrations,
  removeIntegration,
  removeRule,
  replayDelivery,
  rotateSecret,
  saveRule,
  sendTest,
  TEMPLATES,
  updateIntegration,
} from "../services/integrations.ts";
import { connectSlack, disconnectSlack, fromSlack, removeRoute, retrySlackMessage, saveRoute, slackEvent, slackInteraction, slackOverview, testRoute, type SlackOptions } from "../services/slack.ts";

// Connected apps, alerts and Slack.
//
//   POST /v1/app-events            an app sends events, with its secret
//   /v1/agent/alerts...            the team works alerts
//   /v1/admin/integrations...      an administrator connects and looks after apps
//   /v1/admin/slack...             and Slack
//   /v1/slack/:workspace/...       Slack calls us

const id = z.object({ id: z.uuid() });
const two = z.object({ id: z.uuid(), other: z.uuid() });
const number = z.string().regex(/^\d{1,18}$/);
const name = z.string().trim().min(1).max(60);
const word = z.string().trim().min(1).max(100);
const integrationFields = {
  icon: z.enum(ICONS).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  channel_ids: z.array(z.uuid()).max(50).optional(),
  default_channel_id: z.uuid().nullable().optional(),
  allowed_events: z.array(word).max(50).optional(),
  allowed_fields: z.array(z.string().trim().min(1).max(80)).max(40).optional(),
  // Where each thing is found in what the app sends, as a dotted path: { "event": "type", "fields": "data" }.
  mapping: z.record(z.enum(["event", "id", "occurred_at", "fields"]), z.string().trim().regex(/^[A-Za-z0-9_.-]{1,100}$/)).optional(),
  escalate_after_minutes: z.number().int().min(1).max(10_080).nullable().optional(),
  escalate_to: z.uuid().nullable().optional(),
  escalation_policy_id: z.uuid().nullable().optional(),
};
const createBody = z.object({ kind: z.enum(["monitoring", "events"]), name, ...integrationFields });
const updateBody = z.object({ name: name.optional(), enabled: z.boolean().optional(), ...integrationFields });
const ruleBody = z.object({
  name: word,
  event: word,
  group_by: z.array(z.string().trim().min(1).max(80)).max(5).optional(),
  threshold: z.number().int().min(1).max(10_000).optional(),
  window_minutes: z.number().int().min(1).max(1_440).optional(),
  severity: z.enum(SEVERITIES).optional(),
  title: z.string().trim().min(1).max(200),
  resolve_event: word.nullable().optional(),
  quiet_minutes: z.number().int().min(1).max(10_080).nullable().optional(),
  channel_id: z.uuid().nullable().optional(),
  enabled: z.boolean().optional(),
});
const windowBody = z.object({
  starts_at: z.coerce.date(),
  ends_at: z.coerce.date(),
  service: word.nullable().optional(),
  reason: z.string().trim().max(200).nullable().optional(),
});
const routeBody = z.object({
  event: z.enum(["alert", "incident"]),
  integration_id: z.uuid().nullable().optional(),
  min_severity: z.enum(SEVERITIES).nullable().optional(),
  slack_channel_id: z.string().trim().regex(/^[A-Z0-9]{6,40}$/, "A Slack channel ID looks like C0123ABCD. It is at the bottom of the channel's details in Slack."),
  slack_channel_name: z.string().trim().max(100).nullable().optional(),
  enabled: z.boolean().optional(),
});

export interface AlertsApiOptions {
  /** Stands in for Slack in tests. */
  slackFetch?: typeof fetch;
}

/** The secret an app sent: a Bearer token, the password of Basic authentication, or its own header. */
function secretOf(request: FastifyRequest): string {
  const header = request.headers.authorization ?? "";
  if (header.startsWith("Bearer ")) return header.slice(7).trim();
  if (header.startsWith("Basic ")) {
    const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
    return decoded.slice(decoded.indexOf(":") + 1);
  }
  const own = request.headers["x-logasupport-token"];
  return typeof own === "string" ? own.trim() : "";
}

export function registerAlertsApi(app: FastifyInstance, pool: Pool, config: Config, options: AlertsApiOptions = {}): void {
  const read = { preHandler: [requireStaff(pool, config)] };
  const work = { preHandler: [requireStaff(pool, config), requirePermission("incidents.manage")] };
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("developer.manage")] };
  const viewer = (request: FastifyRequest): Viewer => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId, role: request.staff!.role });
  const as = <T>(request: FastifyRequest, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, request.staff!.workspaceId, fn);
  const slack: SlackOptions = { secretsKey: config.secretsKey, fetch: options.slackFetch ?? fetch, apiBase: config.slackApiUrl };

  // ---- An app sends events ----
  app.post("/v1/app-events", { config: { rateLimit: { max: config.rateLimits.appEvents ?? 300, timeWindow: "1 minute" } } }, async (request, reply) => {
    const secret = secretOf(request);
    if (!secret) throw unauthorized("Send the app's secret as a Bearer token.");
    const found = await pool.query<{ workspace_id: string; integration_id: string }>("SELECT workspace_id, integration_id FROM resolve_integration_token($1)", [hashToken(secret)]);
    const source = found.rows[0];
    if (!source) throw unauthorized("That secret is not valid.");
    if ((await pool.query<{ suspended: boolean }>("SELECT workspace_is_suspended($1) AS suspended", [source.workspace_id])).rows[0]?.suspended) {
      throw new DomainError(403, "workspace_suspended", "This workspace has been suspended. Nothing new is accepted.");
    }
    const received = await receive(pool, { workspaceId: source.workspace_id, integrationId: source.integration_id }, request.body);
    if (received.outcome === "rejected") {
      return reply.code(422).send({ error: { code: "not_understood", message: received.detail ?? "The request could not be read." }, delivery_id: received.delivery_id });
    }
    // Had before, or late: the sender did nothing wrong and should not send it again.
    return reply.code(202).send(received);
  });

  // ---- The team works alerts ----
  app.get("/v1/agent/alerts", read, async (request) => {
    const query = z.object({ state: z.enum(ALERT_STATES).optional(), integration_id: z.uuid().optional() }).parse(request.query);
    return as(request, async (tx) => ({
      alerts: await listAlerts(tx, viewer(request), { state: query.state, integrationId: query.integration_id }),
      unacknowledged: await unacknowledgedAlerts(tx),
    }));
  });

  app.get("/v1/agent/alerts/unacknowledged", read, async (request) => ({ unacknowledged: await as(request, (tx) => unacknowledgedAlerts(tx)) }));

  app.get("/v1/agent/alerts/:id", read, (request) => as(request, (tx) => getAlert(tx, id.parse(request.params).id)));

  app.post("/v1/agent/alerts/:id/acknowledge", work, async (request) => {
    const body = z.object({ acknowledged: z.boolean().optional() }).parse(request.body ?? {});
    return as(request, async (tx) => {
      await acknowledgeAlert(tx, { ...viewer(request), displayName: request.staff!.displayName }, id.parse(request.params).id, body.acknowledged ?? true);
      return getAlert(tx, id.parse(request.params).id);
    });
  });

  app.put("/v1/agent/alerts/:id/owner", work, async (request) => {
    const body = z.object({ membership_id: z.uuid().nullable() }).parse(request.body);
    return as(request, async (tx) => {
      await assignAlert(tx, viewer(request), id.parse(request.params).id, body.membership_id);
      return getAlert(tx, id.parse(request.params).id);
    });
  });

  app.post("/v1/agent/alerts/:id/close", work, (request) =>
    as(request, async (tx) => {
      await closeAlert(tx, viewer(request), id.parse(request.params).id);
      return getAlert(tx, id.parse(request.params).id);
    }),
  );

  /** Makes an incident of this alert, or ties it to one that is already open. Answers with the incident. */
  app.post("/v1/agent/alerts/:id/incident", work, async (request, reply) => {
    const body = z.object({ incident_id: z.uuid().optional(), title: z.string().trim().min(1).max(200).optional(), lead_id: z.uuid().optional() }).parse(request.body ?? {});
    const alertId = id.parse(request.params).id;
    const incident = await as(request, async (tx) => {
      if (!body.incident_id) return incidentFromAlert(tx, viewer(request), alertId, { title: body.title, leadId: body.lead_id });
      await linkAlertToIncident(tx, viewer(request), alertId, body.incident_id);
      return getIncident(tx, body.incident_id);
    });
    return reply.code(body.incident_id ? 200 : 201).send(incident);
  });

  // ---- An administrator connects and looks after apps ----
  app.get("/v1/admin/integrations", admin, async (request) => ({ integrations: await as(request, (tx) => listIntegrations(tx)), templates: TEMPLATES, icons: ICONS, events_url: `${config.publicApiUrl}/v1/app-events` }));

  app.post("/v1/admin/integrations", admin, async (request, reply) => {
    const body = createBody.parse(request.body);
    const created = await as(request, (tx) => createIntegration(tx, viewer(request), body));
    // The only time the secret is shown.
    return reply.code(201).header("cache-control", "no-store").send(created);
  });

  app.get("/v1/admin/integrations/:id", admin, (request) => as(request, (tx) => getIntegration(tx, id.parse(request.params).id)));

  app.patch("/v1/admin/integrations/:id", admin, async (request) => {
    const body = updateBody.parse(request.body);
    return as(request, (tx) => updateIntegration(tx, viewer(request), id.parse(request.params).id, body));
  });

  app.delete("/v1/admin/integrations/:id", admin, async (request, reply) => {
    await as(request, (tx) => removeIntegration(tx, viewer(request), id.parse(request.params).id));
    return reply.code(204).send();
  });

  app.post("/v1/admin/integrations/:id/rotate", admin, async (request, reply) => {
    const body = z.object({ end_old_now: z.boolean().optional() }).parse(request.body ?? {});
    const rotated = await as(request, (tx) => rotateSecret(tx, viewer(request), id.parse(request.params).id, { endOldNow: body.end_old_now === true }));
    return reply.header("cache-control", "no-store").send(rotated);
  });

  app.post("/v1/admin/integrations/:id/test", admin, (request) => as(request, (tx) => sendTest(tx, viewer(request), id.parse(request.params).id)));

  app.post("/v1/admin/integrations/:id/rules", admin, async (request, reply) => {
    const body = ruleBody.parse(request.body);
    return reply.code(201).send(await as(request, (tx) => saveRule(tx, viewer(request), id.parse(request.params).id, null, body)));
  });
  app.put("/v1/admin/integrations/:id/rules/:other", admin, async (request) => {
    const params = two.parse(request.params);
    const body = ruleBody.parse(request.body);
    return as(request, (tx) => saveRule(tx, viewer(request), params.id, params.other, body));
  });
  app.delete("/v1/admin/integrations/:id/rules/:other", admin, (request) => {
    const params = two.parse(request.params);
    return as(request, (tx) => removeRule(tx, viewer(request), params.id, params.other));
  });

  app.post("/v1/admin/integrations/:id/maintenance", admin, async (request, reply) => {
    const body = windowBody.parse(request.body);
    return reply.code(201).send(await as(request, (tx) => addMaintenance(tx, viewer(request), id.parse(request.params).id, body)));
  });
  app.delete("/v1/admin/integrations/:id/maintenance/:other", admin, (request) => {
    const params = two.parse(request.params);
    return as(request, (tx) => endMaintenance(tx, viewer(request), params.id, params.other));
  });

  app.get("/v1/admin/integrations/:id/deliveries", admin, async (request) => {
    const query = z.object({ before: number.optional(), outcome: z.enum(["accepted", "duplicate", "late", "ignored", "suppressed", "rejected", "test"]).optional() }).parse(request.query);
    return as(request, (tx) => listDeliveries(tx, id.parse(request.params).id, query));
  });
  app.get("/v1/admin/integrations/:id/deliveries/:delivery", admin, async (request) => {
    const params = z.object({ id: z.uuid(), delivery: number }).parse(request.params);
    return as(request, (tx) => getDelivery(tx, params.id, params.delivery));
  });
  app.post("/v1/admin/integrations/:id/deliveries/:delivery/replay", admin, async (request) => {
    const params = z.object({ id: z.uuid(), delivery: number }).parse(request.params);
    return replayDelivery(pool, viewer(request), params.id, params.delivery);
  });

  // ---- Slack ----
  app.get("/v1/admin/slack", admin, (request) => as(request, (tx) => slackOverview(tx, config.publicApiUrl, request.staff!.workspaceId)));

  app.put("/v1/admin/slack", admin, async (request, reply) => {
    const body = z.object({ bot_token: z.string().trim().regex(/^xox[a-z]-[A-Za-z0-9-]{10,250}$/, "A bot token starts with xoxb-."), signing_secret: z.string().trim().regex(/^[a-f0-9]{16,128}$/i, "The signing secret is a string of letters a to f and digits.") }).parse(request.body);
    await as(request, (tx) => connectSlack(tx, viewer(request), slack, body));
    return reply.code(204).send();
  });

  app.delete("/v1/admin/slack", admin, async (request, reply) => {
    await as(request, (tx) => disconnectSlack(tx, viewer(request)));
    return reply.code(204).send();
  });

  app.post("/v1/admin/slack/routes", admin, async (request, reply) => {
    const body = routeBody.parse(request.body);
    await as(request, (tx) => saveRoute(tx, viewer(request), null, body));
    return reply.code(201).send();
  });
  app.put("/v1/admin/slack/routes/:id", admin, async (request, reply) => {
    const body = routeBody.parse(request.body);
    await as(request, (tx) => saveRoute(tx, viewer(request), id.parse(request.params).id, body));
    return reply.code(204).send();
  });
  app.delete("/v1/admin/slack/routes/:id", admin, async (request, reply) => {
    await as(request, (tx) => removeRoute(tx, viewer(request), id.parse(request.params).id));
    return reply.code(204).send();
  });
  app.post("/v1/admin/slack/routes/:id/test", admin, async (request, reply) => {
    await as(request, (tx) => testRoute(tx, viewer(request), id.parse(request.params).id));
    return reply.code(202).send();
  });
  app.post("/v1/admin/slack/messages/:id/retry", admin, async (request, reply) => {
    await as(request, (tx) => retrySlackMessage(tx, viewer(request), z.object({ id: number }).parse(request.params).id));
    return reply.code(202).send();
  });

  // ---- Slack calls us. The body is kept as it was sent: the signature is over those exact bytes. ----
  app.register(async (scope) => {
    const keep = (_request: FastifyRequest, body: string, done: (error: Error | null, value?: unknown) => void) => done(null, body);
    scope.addContentTypeParser("application/json", { parseAs: "string" }, keep);
    scope.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, keep);

    const admit = async (request: FastifyRequest): Promise<{ workspaceId: string; raw: string }> => {
      const { workspace } = z.object({ workspace: z.uuid() }).parse(request.params);
      const raw = typeof request.body === "string" ? request.body : "";
      const signed = await fromSlack(pool, config.secretsKey, workspace, { timestamp: request.headers["x-slack-request-timestamp"] as string | undefined, signature: request.headers["x-slack-signature"] as string | undefined }, raw);
      if (!signed) throw unauthorized("That request is not signed by Slack for this workspace.");
      return { workspaceId: workspace, raw };
    };

    scope.post("/v1/slack/:workspace/events", async (request, reply) => {
      const { workspaceId, raw } = await admit(request);
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new DomainError(400, "invalid_request", "The request is not valid.");
      }
      // Slack checks the address once, when it is first entered.
      if (body.type === "url_verification") return reply.send({ challenge: body.challenge });
      // Slack sends again whatever is not answered quickly. A second sending is recognised and left.
      await slackEvent(pool, slack, workspaceId, body);
      return reply.code(200).send();
    });

    scope.post("/v1/slack/:workspace/interactions", async (request, reply) => {
      const { workspaceId, raw } = await admit(request);
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(new URLSearchParams(raw).get("payload") ?? "") as Record<string, unknown>;
      } catch {
        throw new DomainError(400, "invalid_request", "The request is not valid.");
      }
      const say = await slackInteraction(pool, slack, workspaceId, payload);
      // Slack gives an address for answering only the person who pressed the button.
      if (say && typeof payload.response_url === "string" && /^https:\/\/hooks\.slack\.com\//.test(payload.response_url)) {
        await slack.fetch(payload.response_url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ response_type: "ephemeral", replace_original: false, text: say }) }).catch(() => undefined);
      }
      return reply.code(200).send();
    });
  });
}
