import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Fetch, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff, STAFF_COOKIE } from "../lib/auth.ts";
import { requireAdministrator, requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import { syncSeats } from "../services/billing.ts";
import { applicationSupportTopics, saveApplicationSupportTopic } from "../services/admin.ts";
import {
  acceptInvitation,
  bulkInvite,
  createQueue,
  MAX_BULK_INVITES,
  QUEUE_COLORS,
  deleteQueue,
  inviteTeammate,
  lookupInvitation,
  peopleOverview,
  queuesOverview,
  resendInvitation,
  resendWaiting,
  revokeInvitation,
  updateMember,
  updateQueue,
} from "../services/team.ts";

// People, invitations and queues. The administrator routes need an admin
// session; the two invitation routes are for someone who has only the link.

const idParams = z.object({ id: z.uuid() });
const role = z.enum(["admin", "agent"]);
const inviteBody = z.object({ email: z.email().max(254), role });
const bulkInviteBody = z.object({
  // Checked line by line, so one bad address does not stop the rest.
  rows: z
    .array(
      z.object({
        email: z.string().max(400),
        name: z.string().max(400).nullable().optional(),
        role: z.string().max(40).nullable().optional(),
        queues: z.array(z.string().max(200)).max(20).nullable().optional(),
      }),
    )
    .min(1)
    .max(MAX_BULK_INVITES),
  // For lines that do not say.
  role: role.default("agent"),
  team_ids: z.array(z.uuid()).max(20).default([]),
  dry_run: z.boolean().default(false),
});
const memberBody = z
  .object({
    role: role.optional(),
    active: z.boolean().optional(),
    // A custom role for an agent; null puts them back on the built-in Agent role.
    custom_role_id: z.uuid().nullable().optional(),
    desks: z.array(z.enum(["customer", "employee"])).min(1, "Someone on the team works at least one desk.").max(2).optional(),
  })
  .refine((body) => body.role !== undefined || body.active !== undefined || body.desks !== undefined || body.custom_role_id !== undefined, "Nothing to change.");
const queueName = z.string().trim().min(1).max(60);
const queueSupportTopic = z.union([
  z.strictObject({ application_id: z.uuid(), key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/) }),
  z.strictObject({ application_id: z.uuid(), label: z.string().trim().min(1).max(80) }),
]);
const queueFields = {
  description: z.string().trim().max(200).nullable().optional(),
  color: z.enum(QUEUE_COLORS).optional(),
  member_ids: z.array(z.uuid()).max(500).optional(),
  categories: z.array(z.string().trim().min(1).max(63)).max(50).optional(),
  support_topics: z.array(queueSupportTopic).max(30).optional(),
  fallback: z.literal(true).optional(),
};
const createQueueBody = z.object({ name: queueName, ...queueFields });
const updateQueueBody = z.object({ name: queueName.optional(), ...queueFields });
const tokenBody = z.object({ token: z.string().min(20).max(200) });
const acceptBody = tokenBody.extend({
  display_name: z.string().trim().min(1).max(80),
  password: z.string().min(10, "Use at least 10 characters.").max(200).optional(),
});

export function registerTeamApi(app: FastifyInstance, pool: Pool, config: Config, billingFetch: Fetch): void {
  /** Keeps the seats paid for in step with the team. A failure here must not undo the change to the team. */
  const seatsChanged = (request: FastifyRequest, workspaceId: string) =>
    syncSeats(pool, config.billing, billingFetch, workspaceId).catch((error: unknown) => request.log.error(error, "seat sync failed"));

  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdministrator] };
  const settingsOnly = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });
  const inWorkspace = <T>(request: FastifyRequest, work: Parameters<typeof withWorkspace<T>>[2]) =>
    withWorkspace(pool, request.staff!.workspaceId, work);

  // --- People ----------------------------------------------------------------

  app.get("/v1/admin/people", adminOnly, (request) => inWorkspace(request, (tx) => peopleOverview(tx, actorOf(request))));

  app.post("/v1/admin/invitations", adminOnly, async (request, reply) => {
    const body = inviteBody.parse(request.body);
    const created = await inWorkspace(request, (tx) => inviteTeammate(tx, actorOf(request), body));
    return reply.code(201).send(created);
  });

  /** A list of people at once: what would happen with dry_run, then the invitations. */
  app.post("/v1/admin/invitations/bulk", { ...adminOnly, bodyLimit: 4 * 1024 * 1024 }, async (request) => {
    const body = bulkInviteBody.parse(request.body);
    return inWorkspace(request, (tx) => bulkInvite(tx, actorOf(request), { rows: body.rows, role: body.role, teamIds: body.team_ids, dryRun: body.dry_run }));
  });

  app.post("/v1/admin/invitations/resend-waiting", adminOnly, (request) => inWorkspace(request, (tx) => resendWaiting(tx, actorOf(request))));

  app.post("/v1/admin/invitations/:id/resend", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await inWorkspace(request, (tx) => resendInvitation(tx, actorOf(request), id));
    return reply.code(204).send();
  });

  app.delete("/v1/admin/invitations/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await inWorkspace(request, (tx) => revokeInvitation(tx, actorOf(request), id));
    return reply.code(204).send();
  });

  app.patch("/v1/admin/members/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = memberBody.parse(request.body);
    // Access is the same whichever desk the administrator is working in.
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => updateMember(tx, actorOf(request), id, body), { unscoped: true });
    if (body.active !== undefined) await seatsChanged(request, request.staff!.workspaceId);
    return reply.code(204).send();
  });

  // --- Queues ----------------------------------------------------------------

  const canManageTopics = (request: FastifyRequest) =>
    request.staff!.desk === "customer" && request.staff!.permissions.includes("developer.manage");

  app.get("/v1/admin/queues", settingsOnly, (request) => inWorkspace(request, async (tx) => {
    const overview = await queuesOverview(tx);
    if (!canManageTopics(request)) return overview;
    const { rows: applications } = await tx.query<{ id: string; name: string }>(
      "SELECT id, name FROM applications WHERE slug <> 'employee-portal' ORDER BY lower(name), id",
    );
    const support_applications = [];
    for (const application of applications) {
      const topics = (await applicationSupportTopics(tx, application.id)).filter((topic) => topic.visible);
      support_applications.push({ ...application, topics });
    }
    return { ...overview, support_applications };
  }));

  type TopicChanges = NonNullable<z.infer<typeof updateQueueBody>["support_topics"]>;
  const lockTopicApplications = async (request: FastifyRequest, tx: Tx, topics: TopicChanges) => {
    if (!topics.length) return;
    if (!canManageTopics(request)) throw new DomainError(403, "permission_required", "Your role does not allow managing application support topics.");
    const applicationIds = [...new Set(topics.map((topic) => topic.application_id))];
    await tx.query("SELECT id FROM applications WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE", [applicationIds]);
  };

  const applyTopics = async (request: FastifyRequest, tx: Tx, queueId: string, topics: TopicChanges) => {
    for (const topic of topics) {
      const current = await applicationSupportTopics(tx, topic.application_id);
      const existing = "key" in topic ? current.find((item) => item.key === topic.key && item.visible) : undefined;
      if ("key" in topic && !existing) {
        throw new DomainError(409, "topic_unavailable", "One of the selected topics is no longer available. Refresh the queue and try again.");
      }
      if ("label" in topic && current.some((item) => item.label.toLowerCase() === topic.label.toLowerCase())) {
        throw new DomainError(409, "topic_label_taken", "A topic with that name already exists. Choose it from the list or edit it in Applications.");
      }
      if (existing?.queue_id === queueId && existing) continue;
      await saveApplicationSupportTopic(tx, actorOf(request), topic.application_id, {
        key: existing?.key,
        label: "label" in topic ? topic.label : existing!.label,
        queue_id: queueId,
        visible: true,
        position: existing?.position ?? Math.min(100, (current.at(-1)?.position ?? -1) + 1),
      });
    }
  };

  const queueInput = (body: z.infer<typeof updateQueueBody>) => ({
    name: body.name,
    description: body.description === "" ? null : body.description,
    color: body.color,
    memberIds: body.member_ids,
    categories: body.categories,
    fallback: body.fallback,
  });

  app.post("/v1/admin/queues", settingsOnly, async (request, reply) => {
    const body = createQueueBody.parse(request.body);
    const created = await inWorkspace(request, async (tx) => {
      await lockTopicApplications(request, tx, body.support_topics ?? []);
      const queue = await createQueue(tx, actorOf(request), { ...queueInput(body), name: body.name });
      await applyTopics(request, tx, queue.id, body.support_topics ?? []);
      return queue;
    });
    return reply.code(201).send(created);
  });

  app.patch("/v1/admin/queues/:id", settingsOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = updateQueueBody.parse(request.body);
    await inWorkspace(request, async (tx) => {
      await lockTopicApplications(request, tx, body.support_topics ?? []);
      await updateQueue(tx, actorOf(request), id, queueInput(body));
      await applyTopics(request, tx, id, body.support_topics ?? []);
    });
    return reply.code(204).send();
  });

  app.delete("/v1/admin/queues/:id", settingsOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    return inWorkspace(request, (tx) => deleteQueue(tx, actorOf(request), id));
  });

  // --- Accepting an invitation -------------------------------------------------
  // The token travels in the request body, never in a URL, so it is not logged.

  const limited = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  app.post("/v1/staff/invitations/lookup", limited, async (request) => lookupInvitation(pool, tokenBody.parse(request.body).token));

  app.post("/v1/staff/invitations/accept", limited, async (request, reply) => {
    const body = acceptBody.parse(request.body);
    const session = await acceptInvitation(pool, { token: body.token, displayName: body.display_name, password: body.password });
    await seatsChanged(request, session.workspaceId);
    reply.setCookie(STAFF_COOKIE, session.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: config.production,
      path: "/",
      expires: session.expiresAt,
    });
    return reply.code(204).send();
  });
}
