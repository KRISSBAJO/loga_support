import { billingSummary } from "../services/billing.ts";
import { slaSummary } from "../services/sla.ts";
import { incidentForTicket } from "../services/incidents.ts";
import { organizationForTicket } from "../services/organizations.ts";
import { employeeRequestDetail } from "../services/employeeDesk.ts";
import { ticketFields } from "../services/fields.ts";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { CUSTOM_DOMAIN_SQL, customerPortalHost, withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { AiClient } from "../ai/types.ts";
import type { Config } from "../config.ts";
import {
  requestStaffSignInLink,
  requireStaff,
  signInStaff,
  signInWithLink,
  signOutStaff,
  STAFF_COOKIE,
  type SignInResult,
} from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import type { StreamEvent, StreamHub } from "../lib/stream.ts";
import { runAi } from "../services/ai.ts";
import { removeStoredFiles } from "../services/attachments.ts";
import { createSavedReply, deleteSavedReply, listMembers, listSavedReplies } from "../services/desk.ts";
import {
  assignTicket,
  PRIORITIES,
  setPriority,
  getTicketForAgent,
  inboxCounts,
  listEvents,
  listTickets,
  postStaffMessage,
  redactMessage,
  resolveTicket,
  type TicketFilter,
} from "../services/tickets.ts";

// The agent desk API. The workspace always comes from the staff session.

const signInBody = z.object({
  // Optional: with one workspace it is worked out; with several the response lists them.
  workspace: z.string().trim().min(1).max(40).optional(),
  email: z.email().max(320),
  password: z.string().min(1).max(500),
});
const signInLinkBody = z.object({ email: z.email().max(320) });
const staffPreferencesBody = z.object({ notify_assigned: z.boolean(), notify_customer_reply: z.boolean(), notify_due_soon: z.boolean().optional(), notify_mentions: z.boolean().optional() });
const priorityBody = z.object({ priority: z.enum(PRIORITIES) });
const linkSessionBody = z.object({
  token: z.string().min(20).max(200),
  workspace: z.string().trim().min(1).max(40).optional(),
});
const idParams = z.object({ id: z.uuid() });
const messageParams = z.object({ id: z.uuid(), messageId: z.uuid() });
const inboxQuery = z.object({
  cursor: z.string().min(1).max(512).optional(),
  view: z.enum(["all", "mine", "unassigned", "waiting_on_customer", "team"]).default("all"),
  team_id: z.uuid().optional(),
});
const searchQuery = z.object({ q: z.string().trim().min(2).max(200), cursor: z.string().min(1).max(512).optional() });
const messageBody = z.object({
  body: z.string().trim().min(1).max(20_000),
  visibility: z.enum(["public", "internal"]),
  attachment_ids: z.array(z.uuid()).max(5).optional(),
  // For a team-only note: the note it answers.
  reply_to_id: z.uuid().optional(),
});
const assignBody = z
  .object({ assignee_id: z.uuid().nullable().optional(), team_id: z.uuid().nullable().optional() })
  .refine((body) => body.assignee_id !== undefined || body.team_id !== undefined, {
    message: "Send assignee_id, team_id or both.",
  });
const resolveBody = z.object({ resolution_reason: z.string().trim().min(1).max(500) });
const eventsQuery = z.object({ after: z.string().regex(/^\d{1,18}$/).default("0") });
const savedReplyBody = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(20_000),
});
const presenceBody = z.object({ state: z.enum(["viewing", "typing", "left"]) });

/** A stream is closed after this long so the client reconnects and its session is checked again. */
const STREAM_MAX_MS = 15 * 60 * 1000;

export function registerAgentApi(
  app: FastifyInstance,
  pool: Pool,
  config: Config,
  hub: StreamHub,
  store: ObjectStore,
  ai: AiClient,
): void {
  const staffOnly = { preHandler: requireStaff(pool, config) };
  // Changing a request, as opposed to reading it.
  const workOnly = { preHandler: [requireStaff(pool, config), requirePermission("requests.work")] };

  // --- Session ---------------------------------------------------------------

  const signInLimit = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  /** 204 with a session cookie when signed in; 200 with the person's workspaces when they must choose one. */
  const finish = (reply: FastifyReply, result: SignInResult) => {
    if ("workspaces" in result) return reply.code(200).send(result);
    reply.setCookie(STAFF_COOKIE, result.session.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.production,
      path: "/",
      expires: result.session.expiresAt,
    });
    return reply.code(204).send();
  };

  app.post(
    "/v1/staff/sessions",
    signInLimit,
    async (request, reply) => finish(reply, await signInStaff(pool, signInBody.parse(request.body))),
  );

  /** Emails a one-time sign-in link. Also the way back in for someone who forgot their password. */
  app.post("/v1/staff/sign-in-link", signInLimit, async (request, reply) => {
    await requestStaffSignInLink(pool, signInLinkBody.parse(request.body).email);
    return reply.code(204).send();
  });

  app.post("/v1/staff/sessions/link", signInLimit, async (request, reply) =>
    finish(reply, await signInWithLink(pool, linkSessionBody.parse(request.body))),
  );

  app.delete("/v1/staff/sessions", async (request, reply) => {
    const token = request.cookies[STAFF_COOKIE];
    if (token) await signOutStaff(pool, token);
    reply.clearCookie(STAFF_COOKIE, { path: "/" });
    return reply.code(204).send();
  });

  app.get("/v1/staff/me", staffOnly, async (request) => {
    const staff = request.staff!;
    const { found, billing } = await withWorkspace(pool, staff.workspaceId, async (tx) => ({
      found: await tx.query<{ name: string; slug: string; ai_enabled: boolean; employee_desk: boolean; custom_domain: string | null }>(
        `SELECT w.name, w.slug, w.ai_enabled, w.employee_desk, ${CUSTOM_DOMAIN_SQL} AS custom_domain FROM workspaces w`,
      ),
      billing: await billingSummary(tx, config.billing),
    }));
    const { ai_enabled: aiEnabled, custom_domain: customDomain, ...workspaceRow } = found.rows[0]!;
    const workspace = { rows: [workspaceRow] };
    return {
      membership_id: staff.membershipId,
      display_name: staff.displayName,
      role: staff.role,
      // What this person may do, and the name of the role that says so.
      role_name: staff.roleName,
      permissions: staff.permissions,
      // The public demo's visitor: the desk says so, and says that nothing is saved.
      demo: staff.demoVisitor,
      // The platform's support team, looking with this workspace's permission. Read-only.
      support: staff.supportVisitor,
      // The desks this person has been given, and the one this answer is for.
      desks: staff.desks,
      desk: staff.desk,
      // The desk shows the AI buttons only when a provider is configured and the workspace has it on.
      ai: { available: ai.available, enabled: aiEnabled },
      billing,
      workspace: workspace.rows[0],
      help_center_url: `${config.portalScheme}://${customerPortalHost(workspace.rows[0]!.slug, config.portalBaseDomain, customDomain)}`,
      employee_portal_url: workspace.rows[0]!.employee_desk
        ? `${config.portalScheme}://${workspace.rows[0]!.slug}.${config.employeePortalBaseDomain}`
        : null,
    };
  });

  // --- The signed-in agent's own notification choices ------------------------

  app.get("/v1/staff/preferences", staffOnly, async (request) => {
    const staff = request.staff!;
    const found = await withWorkspace(pool, staff.workspaceId, (tx) =>
      tx.query<{ notify_assigned: boolean; notify_customer_reply: boolean; notify_due_soon: boolean; notify_mentions: boolean }>(
        "SELECT notify_assigned, notify_customer_reply, notify_due_soon, notify_mentions FROM staff_memberships WHERE id = $1",
        [staff.membershipId],
      ),
    );
    return found.rows[0];
  });

  app.put("/v1/staff/preferences", staffOnly, async (request, reply) => {
    const staff = request.staff!;
    const body = staffPreferencesBody.parse(request.body);
    await withWorkspace(pool, staff.workspaceId, (tx) =>
      tx.query("UPDATE staff_memberships SET notify_assigned = $2, notify_customer_reply = $3, notify_due_soon = COALESCE($4, notify_due_soon), notify_mentions = COALESCE($5, notify_mentions) WHERE id = $1", [
        staff.membershipId,
        body.notify_assigned,
        body.notify_customer_reply,
        body.notify_due_soon ?? null,
        body.notify_mentions ?? null,
      ]),
    );
    return reply.code(204).send();
  });

  // --- Inbox, queues and search ---------------------------------------------

  app.get("/v1/agent/tickets", staffOnly, async (request) => {
    const staff = request.staff!;
    const query = inboxQuery.parse(request.query);
    let filter: TicketFilter;
    if (query.view === "team") {
      if (!query.team_id) throw new DomainError(400, "invalid_request", "view=team needs team_id.");
      filter = { kind: "team", teamId: query.team_id };
    } else if (query.view === "mine") {
      filter = { kind: "mine", membershipId: staff.membershipId };
    } else {
      filter = { kind: query.view };
    }
    return withWorkspace(pool, staff.workspaceId, (tx) => listTickets(tx, filter, query.cursor));
  });

  app.get("/v1/agent/contacts/:id/tickets", staffOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    const { cursor } = inboxQuery.pick({ cursor: true }).parse(request.query);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) =>
      listTickets(tx, { kind: "contact", contactId: id }, cursor));
  });

  app.get("/v1/agent/inbox-counts", staffOnly, async (request) => {
    const staff = request.staff!;
    return withWorkspace(pool, staff.workspaceId, (tx) => inboxCounts(tx, staff.membershipId));
  });

  app.get("/v1/agent/search", staffOnly, async (request) => {
    const staff = request.staff!;
    const { q, cursor } = searchQuery.parse(request.query);
    return withWorkspace(pool, staff.workspaceId, (tx) => listTickets(tx, { kind: "search", query: q }, cursor));
  });

  app.get("/v1/agent/members", staffOnly, async (request) => {
    const staff = request.staff!;
    return { members: await withWorkspace(pool, staff.workspaceId, (tx) => listMembers(tx)) };
  });

  // --- One ticket ------------------------------------------------------------

  app.get("/v1/agent/tickets/:id", staffOnly, async (request) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    return withWorkspace(pool, staff.workspaceId, async (tx) => ({
      ...(await getTicketForAgent(tx, id)),
      fields: await ticketFields(tx, id),
      // The rules its due times were worked out by.
      sla: await slaSummary(tx),
      // The company the customer belongs to, and what else it has open.
      organization: await organizationForTicket(tx, id),
      // The incident this request is about, if the team has linked it to one.
      incident: await incidentForTicket(tx, id),
      // For an employee's request: its service, answers, approval and tasks.
      employee: await employeeRequestDetail(tx, id),
    }));
  });

  app.post("/v1/agent/tickets/:id/messages", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    const body = messageBody.parse(request.body);
    const message = await withWorkspace(pool, staff.workspaceId, (tx) =>
      postStaffMessage(tx, {
        workspaceId: staff.workspaceId,
        ticketId: id,
        membershipId: staff.membershipId,
        body: body.body,
        visibility: body.visibility,
        attachmentIds: body.attachment_ids,
        replyToId: body.reply_to_id,
        idempotencyKey: z.string().min(1).max(255).optional().parse(request.headers["idempotency-key"]),
      }),
    );
    return reply.code(201).send(message);
  });

  app.post("/v1/agent/tickets/:id/messages/:messageId/redact", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id, messageId } = messageParams.parse(request.params);
    const storageKeys = await withWorkspace(pool, staff.workspaceId, (tx) =>
      redactMessage(tx, { workspaceId: staff.workspaceId, ticketId: id, messageId, membershipId: staff.membershipId }),
    );
    await removeStoredFiles(store, storageKeys);
    return reply.code(204).send();
  });

  /** "Assign to me". */
  app.post("/v1/agent/tickets/:id/claim", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, staff.workspaceId, (tx) =>
      assignTicket(tx, {
        workspaceId: staff.workspaceId,
        ticketId: id,
        actorMembershipId: staff.membershipId,
        assigneeId: staff.membershipId,
      }),
    );
    return reply.code(204).send();
  });

  /** Hand a ticket to a teammate, move it to another team queue, or both. */
  app.post("/v1/agent/tickets/:id/assign", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    const body = assignBody.parse(request.body);
    await withWorkspace(pool, staff.workspaceId, (tx) =>
      assignTicket(tx, {
        workspaceId: staff.workspaceId,
        ticketId: id,
        actorMembershipId: staff.membershipId,
        assigneeId: body.assignee_id,
        teamId: body.team_id,
      }),
    );
    return reply.code(204).send();
  });

  /** Say how pressing a request is. */
  app.post("/v1/agent/tickets/:id/priority", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    const { priority } = priorityBody.parse(request.body);
    await withWorkspace(pool, staff.workspaceId, (tx) =>
      setPriority(tx, { workspaceId: staff.workspaceId, ticketId: id, membershipId: staff.membershipId, priority }),
    );
    return reply.code(204).send();
  });

  app.post("/v1/agent/tickets/:id/resolve", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    const body = resolveBody.parse(request.body);
    await withWorkspace(pool, staff.workspaceId, (tx) =>
      resolveTicket(tx, staff.workspaceId, id, staff.membershipId, body.resolution_reason),
    );
    return reply.code(204).send();
  });

  // --- AI assistance ----------------------------------------------------------
  // Both return text for the agent. Neither sends anything or changes the ticket.

  const aiLimit = { ...workOnly, config: { rateLimit: { max: config.rateLimits.ai, timeWindow: "1 minute" } } };
  const portals = { scheme: config.portalScheme, customerDomain: config.portalBaseDomain, employeeDomain: config.employeePortalBaseDomain };

  app.post("/v1/agent/tickets/:id/ai/summary", aiLimit, async (request) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    return runAi(pool, ai, { workspaceId: staff.workspaceId, membershipId: staff.membershipId, ticketId: id, kind: "summary", portals });
  });

  app.post("/v1/agent/tickets/:id/ai/draft", aiLimit, async (request) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    return runAi(pool, ai, { workspaceId: staff.workspaceId, membershipId: staff.membershipId, ticketId: id, kind: "draft", portals });
  });

  // --- Saved replies ----------------------------------------------------------

  app.get("/v1/agent/saved-replies", staffOnly, async (request) => {
    const staff = request.staff!;
    return { saved_replies: await withWorkspace(pool, staff.workspaceId, (tx) => listSavedReplies(tx)) };
  });

  app.post("/v1/agent/saved-replies", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const body = savedReplyBody.parse(request.body);
    const created = await withWorkspace(pool, staff.workspaceId, (tx) =>
      createSavedReply(tx, { workspaceId: staff.workspaceId, membershipId: staff.membershipId, ...body }),
    );
    return reply.code(201).send(created);
  });

  app.delete("/v1/agent/saved-replies/:id", workOnly, async (request, reply) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, staff.workspaceId, (tx) => deleteSavedReply(tx, id));
    return reply.code(204).send();
  });

  // --- Events, live push and presence ---------------------------------------

  app.get("/v1/agent/events", staffOnly, async (request) => {
    const staff = request.staff!;
    const { after } = eventsQuery.parse(request.query);
    return withWorkspace(pool, staff.workspaceId, (tx) => listEvents(tx, after));
  });

  /**
   * Server-sent events. Pushes "changed" (go and read the event cursor) and
   * "presence". The subscription is bound to the session's workspace.
   */
  app.get("/v1/agent/stream", staffOnly, (request, reply) => {
    const staff = request.staff!;
    reply.hijack();
    const stream = reply.raw;
    stream.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    stream.write("retry: 3000\n\n");

    const send = (event: StreamEvent) => stream.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const unsubscribe = hub.subscribe(staff.workspaceId, send, { desk: staff.desk, membershipId: staff.membershipId });
    const heartbeat = setInterval(() => stream.write(": keep-alive\n\n"), 25_000);
    const expiry = setTimeout(() => stream.end(), STREAM_MAX_MS);
    request.raw.on("close", () => {
      clearInterval(heartbeat);
      clearTimeout(expiry);
      unsubscribe();
    });
  });

  app.post("/v1/agent/tickets/:id/presence", staffOnly, async (request) => {
    const staff = request.staff!;
    const { id } = idParams.parse(request.params);
    const { state } = presenceBody.parse(request.body);
    // Presence is only recorded for a ticket this workspace can see.
    const visible = await withWorkspace(pool, staff.workspaceId, (tx) =>
      tx.query("SELECT 1 FROM tickets WHERE id = $1", [id]),
    );
    if (visible.rowCount === 0) throw notFound("Ticket");
    const viewers = hub.setPresence(
      staff.workspaceId,
      id,
      { membershipId: staff.membershipId, displayName: staff.displayName },
      state,
      staff.desk,
    );
    return { viewers };
  });
}
