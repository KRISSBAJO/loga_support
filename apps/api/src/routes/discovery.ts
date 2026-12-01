import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { SEVERITIES, withWorkspace, type Pool } from "@logaxp/db";
import type { AiClient } from "../ai/types.ts";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { updateRule } from "../services/automation.ts";
import { articleRevisions, catchUp, draftFromRequest, draftFromThread, reviewArticle } from "../services/catchup.ts";
import type { Viewer } from "../services/channels.ts";
import { SEARCH_TYPES, searchWorkspace } from "../services/search.ts";
import { addReminder, changeReminder, deleteView, listReminders, listViews, openView, runFilter, saveView, snoozeActivity, suggestedViews, VIEW_RECORDS } from "../services/views.ts";
import { listVersions, previewRule, versionToRestore, whyHere } from "../services/workflows.ts";

// Finding, keeping and trusting: workspace search, saved views, reminders,
// knowledge drafts and catch-ups from discussions, and what makes automation
// explainable (a dry run, every version, "why is this here?").

const id = z.object({ id: z.uuid() });
const number = z.string().regex(/^\d{1,18}$/);
const day = z.coerce.date();
const searchQuery = z.object({
  q: z.string().trim().min(2).max(200),
  type: z.enum(SEARCH_TYPES).optional(),
  team_id: z.uuid().optional(),
  author_id: z.uuid().optional(),
  status: z.enum(["open", "resolved"]).optional(),
  app_id: z.uuid().optional(),
  from: day.optional(),
  to: day.optional(),
});
const filters = z
  .object({
    status: z.enum(["open", "resolved", "closed", "any"]),
    waiting_on: z.enum(["team", "customer", "third_party"]),
    team_id: z.uuid(),
    assignee: z.union([z.literal("me"), z.literal("unassigned"), z.uuid()]),
    priority: z.enum(["low", "normal", "high", "urgent"]),
    topic: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/),
    due: z.enum(["overdue", "soon"]),
    in_incident: z.boolean(),
    field: z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), value: z.string().max(200) }),
    text: z.string().trim().min(1).max(100),
    state: z.enum(["open", "unacknowledged", "mine", "resolved", "suppressed", "all"]),
    min_severity: z.enum(SEVERITIES),
    integration_id: z.uuid(),
    lead: z.union([z.literal("me"), z.uuid()]),
  })
  .partial()
  .strict();
const viewBody = z.object({
  name: z.string().trim().min(1).max(80),
  record: z.enum(VIEW_RECORDS),
  shared: z.boolean().optional(),
  filters,
  columns: z.array(z.string().max(80)).max(12).optional(),
  sort: z.enum(["updated", "created", "due", "priority", "severity"]).optional(),
});
const reminderBody = z.object({
  ticket_id: z.uuid().optional(),
  post_id: number.optional(),
  alert_id: z.uuid().optional(),
  incident_id: z.uuid().optional(),
  due_at: z.coerce.date().nullable().optional(),
  note: z.string().trim().max(300).nullable().optional(),
});
const text = (max: number) => z.string().trim().min(1).max(max);
const previewBody = z.object({
  conditions: z
    .object({ topic: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/), application_id: z.uuid(), organization_id: z.uuid(), team_id: z.uuid(), contains: text(300) })
    .partial()
    .strict(),
  actions: z
    .array(
      z.discriminatedUnion("type", [
        z.object({ type: z.literal("set_queue"), team_id: z.uuid() }),
        z.object({ type: z.literal("assign"), membership_id: z.uuid() }),
        z.object({ type: z.literal("add_note"), body: text(5_000) }),
        z.object({ type: z.literal("send_reply"), body: text(5_000) }),
        z.object({ type: z.literal("resolve"), reason: text(500) }),
      ]),
    )
    .max(5)
    .default([]),
});

export function registerDiscoveryApi(app: FastifyInstance, pool: Pool, config: Config, ai: AiClient): void {
  const read = { preHandler: [requireStaff(pool, config)] };
  const write = { preHandler: [requireStaff(pool, config), requirePermission("knowledge.write")] };
  const settings = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const aiLimit = { preHandler: [requireStaff(pool, config), requirePermission("requests.work")], config: { rateLimit: { max: config.rateLimits.ai, timeWindow: "1 minute" } } };
  const viewer = (request: FastifyRequest): Viewer => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId, role: request.staff!.role });
  const as = <T>(request: FastifyRequest, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, request.staff!.workspaceId, fn);

  // ---- Search ----
  /**
   * What the global search box finds beside the workspace search: teammates, customers and
   * organizations, by name (and a customer by email). A customer is offered only with a request
   * this person can open, and opens at the newest one. Read as the person asking.
   */
  app.get("/v1/agent/quick-find", read, async (request) => {
    const q = z.object({ q: z.string().trim().min(1).max(100) }).parse(request.query).q;
    // What was typed, matched as typed: % and _ are not wildcards here.
    const like = `%${q.replace(/[\\%_]/g, (char) => "\\" + char)}%`;
    return as(request, async (tx) => ({
      people: (
        await tx.query<{ id: string; name: string; you: boolean }>(
          `SELECT m.id, m.display_name AS name, m.id = $2 AS you FROM staff_memberships m
            WHERE m.deactivated_at IS NULL AND NOT m.support_visitor AND NOT m.demo_visitor AND m.display_name ILIKE $1
            ORDER BY lower(m.display_name) LIMIT 6`,
          [like, request.staff!.membershipId],
        )
      ).rows,
      customers: (
        await tx.query<{ id: string; name: string | null; email: string | null; ticket_id: string; desk: string; reference: string }>(
          `SELECT c.id, c.display_name AS name, c.email::text AS email, t.id AS ticket_id, t.desk, t.reference
             FROM contacts c
             CROSS JOIN LATERAL (SELECT t.id, t.desk, t.reference FROM tickets t WHERE t.contact_id = c.id ORDER BY t.updated_at DESC LIMIT 1) t
            WHERE c.erased_at IS NULL AND (c.display_name ILIKE $1 OR c.email::text ILIKE $1)
            ORDER BY lower(COALESCE(c.display_name, c.email::text)) LIMIT 6`,
          [like],
        )
      ).rows,
      organizations: (
        await tx.query<{ id: string; name: string }>("SELECT o.id, o.name FROM customer_organizations o WHERE o.name ILIKE $1 ORDER BY lower(o.name) LIMIT 4", [like])
      ).rows,
    }));
  });

  app.get("/v1/agent/workspace-search", read, async (request) => {
    const query = searchQuery.parse(request.query);
    return as(request, (tx) => searchWorkspace(tx, viewer(request), query));
  });

  // ---- Saved views ----
  app.get("/v1/agent/views", read, async (request) =>
    as(request, async (tx) => {
      const teams = await tx.query<{ id: string; name: string }>("SELECT id, name FROM teams ORDER BY lower(name)");
      return { views: await listViews(tx, viewer(request), request.staff!.desk), suggested: suggestedViews(teams.rows) };
    }),
  );

  app.post("/v1/agent/views", read, async (request, reply) => {
    const body = viewBody.parse(request.body);
    return reply.code(201).send(await as(request, (tx) => saveView(tx, viewer(request), request.staff!.desk, null, body)));
  });

  app.put("/v1/agent/views/:id", read, async (request) => {
    const body = viewBody.parse(request.body);
    return as(request, (tx) => saveView(tx, viewer(request), request.staff!.desk, id.parse(request.params).id, body));
  });

  app.delete("/v1/agent/views/:id", read, async (request, reply) => {
    await as(request, (tx) => deleteView(tx, viewer(request), id.parse(request.params).id));
    return reply.code(204).send();
  });

  /** The view, and what it matches now for this person. */
  app.get("/v1/agent/views/:id/results", read, (request) => as(request, (tx) => openView(tx, viewer(request), request.staff!.desk, id.parse(request.params).id)));

  /** Tries a filter without saving it: what a view being built would show. */
  app.post("/v1/agent/views/preview", read, async (request) => {
    const body = viewBody.pick({ record: true, filters: true, sort: true }).parse(request.body);
    return as(request, (tx) => runFilter(tx, viewer(request), body.record, body.filters, body.sort ?? "updated"));
  });

  // ---- Reminders ----
  app.get("/v1/agent/reminders", read, async (request) => ({ reminders: await as(request, (tx) => listReminders(tx, viewer(request))) }));

  app.post("/v1/agent/reminders", read, async (request, reply) => {
    const body = reminderBody.parse(request.body);
    return reply.code(201).send(await as(request, (tx) => addReminder(tx, viewer(request), body, body.due_at ?? null, body.note ?? null)));
  });

  app.patch("/v1/agent/reminders/:id", read, async (request, reply) => {
    const params = z.object({ id: number }).parse(request.params);
    const body = z.object({ done: z.boolean().optional(), due_at: z.coerce.date().nullable().optional() }).parse(request.body);
    await as(request, (tx) => changeReminder(tx, viewer(request), params.id, body));
    return reply.code(204).send();
  });

  /** "Not now" on a line in Activity: it comes back at the time chosen. */
  app.post("/v1/agent/activity/:id/snooze", read, async (request, reply) => {
    const params = z.object({ id: number }).parse(request.params);
    const body = z.object({ until: z.coerce.date() }).parse(request.body);
    return reply.code(201).send(await as(request, (tx) => snoozeActivity(tx, viewer(request), params.id, body.until)));
  });

  // ---- Knowledge from discussions ----
  app.post("/v1/agent/posts/:id/article", write, async (request, reply) => {
    const params = z.object({ id: number }).parse(request.params);
    const body = z.object({ title: z.string().trim().max(200).optional() }).parse(request.body ?? {});
    return reply.code(201).send(await as(request, (tx) => draftFromThread(tx, viewer(request), params.id, body.title)));
  });

  app.post("/v1/agent/tickets/:id/article", write, async (request, reply) => {
    const body = z.object({ title: z.string().trim().max(200).optional() }).parse(request.body ?? {});
    return reply.code(201).send(await as(request, (tx) => draftFromRequest(tx, viewer(request), id.parse(request.params).id, body.title)));
  });

  app.post("/v1/agent/articles/:id/review", write, async (request, reply) => {
    await as(request, (tx) => reviewArticle(tx, viewer(request), id.parse(request.params).id));
    return reply.code(204).send();
  });

  app.get("/v1/agent/articles/:id/revisions", read, async (request) => ({ revisions: await as(request, (tx) => articleRevisions(tx, id.parse(request.params).id)) }));

  // ---- AI catch-up ----
  app.post("/v1/agent/posts/:id/catch-up", aiLimit, async (request) => catchUp(pool, ai, viewer(request), { postId: z.object({ id: number }).parse(request.params).id }));
  app.post("/v1/agent/incidents/:id/catch-up", aiLimit, async (request) => catchUp(pool, ai, viewer(request), { incidentId: id.parse(request.params).id }));

  // ---- Automation: try it, see its history, go back, and ask why ----
  app.post("/v1/admin/automations/preview", settings, async (request) => {
    const body = previewBody.parse(request.body);
    return as(request, (tx) => previewRule(tx, body));
  });

  app.get("/v1/admin/automations/:id/versions", settings, async (request) => ({ versions: await as(request, (tx) => listVersions(tx, id.parse(request.params).id)) }));

  /** Makes an earlier version the newest one. The rule's history keeps both. */
  app.post("/v1/admin/automations/:id/rollback", settings, async (request) => {
    const body = z.object({ version: z.number().int().min(1) }).parse(request.body);
    const ruleId = id.parse(request.params).id;
    return as(request, async (tx) => {
      const earlier = await versionToRestore(tx, ruleId, body.version);
      return updateRule(tx, viewer(request), request.staff!.desk, ruleId, earlier, `Rolled back to version ${body.version}`);
    });
  });

  /** How a request came to be in its queue and with its owner. */
  app.get("/v1/agent/tickets/:id/why", read, (request) => as(request, (tx) => whyHere(tx, id.parse(request.params).id)));
}
