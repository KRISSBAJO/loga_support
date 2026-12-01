import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requestScope, withWorkspace, type Desk, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { postStaffMessage } from "../services/tickets.ts";
import { requirePermission } from "../lib/permissions.ts";
import { listActivity, markActivityRead, unreadActivity } from "../services/activity.ts";
import {
  createChannel,
  createPost,
  deletePost,
  discussionsOf,
  editPost,
  mayShareRecord,
  openDirect,
  replyTarget,
  reactToPost,
  MAX_DIRECT_PEOPLE,
  followThread,
  getChannel,
  getThread,
  joinChannel,
  leaveChannel,
  listChannels,
  listPosts,
  markChannelRead,
  pinPost,
  setMember,
  updateChannel,
  type Viewer,
} from "../services/channels.ts";

// Channels, threads and the Activity inbox. Every route runs as the signed-in
// person, so the database decides what they can read; reading is open to any
// member of staff, and writing needs the same permission as working on requests.

const id = z.object({ id: z.uuid() });
const postId = z.object({ id: z.string().regex(/^\d{1,18}$/) });
const channelBody = z.object({
  name: z.string().trim().min(1).max(80),
  topic: z.string().trim().max(250).nullable().optional(),
  kind: z.enum(["team", "cross", "incident"]).optional(),
  visibility: z.enum(["workspace", "private"]).optional(),
  team_id: z.uuid().nullable().optional(),
  member_ids: z.array(z.uuid()).max(200).optional(),
});
const channelChange = channelBody.partial().extend({ archived: z.boolean().optional() });
const memberBody = z.object({ membership_id: z.uuid(), role: z.enum(["owner", "member"]).optional(), remove: z.boolean().optional() });
const text = z.string().trim().min(1).max(10_000);
const postBody = z.object({ body: text, parent_id: z.string().regex(/^\d{1,18}$/).optional(), ticket_id: z.uuid().optional(), incident_id: z.uuid().optional() });
const pageQuery = z.object({ before: z.string().regex(/^\d{1,18}$/).optional(), limit: z.coerce.number().int().min(1).max(100).optional() });
const activityQuery = pageQuery.extend({ filter: z.enum(["all", "unread", "mentions", "assigned"]).optional() });
const readBody = z.object({
  ids: z.array(z.string().regex(/^\d{1,18}$/)).max(200).optional(),
  all: z.boolean().optional(),
  ticket_id: z.uuid().optional(),
  thread_id: z.string().regex(/^\d{1,18}$/).optional(),
  unread: z.boolean().optional(),
});

export function registerChannelsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const read = { preHandler: [requireStaff(pool, config)] };
  const write = { preHandler: [requireStaff(pool, config), requirePermission("requests.work")] };
  const viewer = (request: FastifyRequest): Viewer => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId, role: request.staff!.role });
  const as = <T>(request: FastifyRequest, work: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, request.staff!.workspaceId, work);

  // ---- Channels ----
  app.get("/v1/agent/channels", read, async (request) => {
    const archived = (request.query as { archived?: string } | undefined)?.archived === "true";
    return { channels: await as(request, (tx) => listChannels(tx, viewer(request), archived)) };
  });

  app.post("/v1/agent/channels", write, async (request, reply) => {
    const body = channelBody.parse(request.body);
    return reply.code(201).send(await as(request, (tx) => createChannel(tx, viewer(request), body)));
  });

  app.get("/v1/agent/channels/:id", read, (request) => as(request, (tx) => getChannel(tx, viewer(request), id.parse(request.params).id)));

  app.patch("/v1/agent/channels/:id", write, async (request) => {
    const body = channelChange.parse(request.body);
    return as(request, (tx) => updateChannel(tx, viewer(request), id.parse(request.params).id, body));
  });

  app.post("/v1/agent/channels/:id/join", write, async (request, reply) => {
    await as(request, (tx) => joinChannel(tx, viewer(request), id.parse(request.params).id));
    return reply.code(204).send();
  });

  app.post("/v1/agent/channels/:id/leave", write, async (request, reply) => {
    await as(request, (tx) => leaveChannel(tx, viewer(request), id.parse(request.params).id));
    return reply.code(204).send();
  });

  app.post("/v1/agent/channels/:id/members", write, async (request) => {
    const body = memberBody.parse(request.body);
    return as(request, (tx) => setMember(tx, viewer(request), id.parse(request.params).id, { membershipId: body.membership_id, role: body.role, remove: body.remove }));
  });

  app.post("/v1/agent/channels/:id/read", read, async (request, reply) => {
    const body = z.object({ post_id: z.string().regex(/^\d{1,18}$/).optional() }).parse(request.body ?? {});
    await as(request, (tx) => markChannelRead(tx, viewer(request), id.parse(request.params).id, body.post_id));
    return reply.code(204).send();
  });

  // ---- Posts and threads ----
  app.get("/v1/agent/channels/:id/posts", read, async (request) => {
    const query = pageQuery.parse(request.query);
    return listPosts(pool, viewer(request), id.parse(request.params).id, query);
  });

  app.post("/v1/agent/channels/:id/posts", write, async (request, reply) => {
    const body = postBody.parse(request.body);
    const created = await createPost(pool, viewer(request), id.parse(request.params).id, { body: body.body, parentId: body.parent_id, ticketId: body.ticket_id, incidentId: body.incident_id });
    return reply.code(201).send(created);
  });

  app.get("/v1/agent/posts/:id", read, (request) => getThread(pool, viewer(request), postId.parse(request.params).id));

  app.patch("/v1/agent/posts/:id", write, async (request, reply) => {
    const body = z
      .object({ body: text.optional(), ticket_id: z.uuid().nullable().optional(), incident_id: z.uuid().nullable().optional() })
      .refine((value) => value.body !== undefined || value.ticket_id !== undefined || value.incident_id !== undefined, "Change the words, the linked record, or both.")
      .refine((value) => !(value.ticket_id && value.incident_id), "A post points to a request or an incident, not both.")
      .parse(request.body);
    // Either key present changes the link; both null (or the one given null) takes it away.
    const relinking = body.ticket_id !== undefined || body.incident_id !== undefined;
    const record = relinking ? (body.ticket_id || body.incident_id ? { ticketId: body.ticket_id ?? null, incidentId: body.incident_id ?? null } : null) : undefined;
    if (record) await mayShareRecord(pool, viewer(request), record.ticketId, record.incidentId);
    await as(request, (tx) => editPost(tx, viewer(request), postId.parse(request.params).id, { body: body.body, record }));
    return reply.code(204).send();
  });

  /**
   * Answers a line in my Activity from the notification about it, without opening anything: in its
   * thread or conversation, or as a team-only note on the request. Never a reply to a customer.
   * The line is read afterwards.
   */
  app.post("/v1/agent/activity/:id/reply", write, async (request, reply) => {
    const lineId = z.object({ id: z.string().regex(/^\d{1,18}$/) }).parse(request.params).id;
    const body = z.object({ body: text }).parse(request.body);
    const staff = request.staff!;
    const target = await as(request, (tx) => replyTarget(tx, viewer(request), lineId));
    let posted: { type: "post" | "note"; id: string };
    if (target.type === "post") {
      posted = { type: "post", id: (await createPost(pool, viewer(request), target.channelId, { body: body.body, parentId: target.parentId })).id };
    } else {
      // A request on the other desk is answered on that desk, if it is one of theirs.
      const ticketDesk = (await withWorkspace(pool, staff.workspaceId, (tx) => tx.query<{ desk: Desk }>("SELECT desk FROM tickets WHERE id = $1", [target.ticketId]), { unscoped: true })).rows[0]?.desk;
      if (!ticketDesk || !staff.desks.includes(ticketDesk)) throw new DomainError(404, "not_found", "Request not found");
      const note = await requestScope.run({ workspaceId: staff.workspaceId, membershipId: staff.membershipId, desk: ticketDesk }, () =>
        withWorkspace(pool, staff.workspaceId, (tx) =>
          postStaffMessage(tx, { workspaceId: staff.workspaceId, ticketId: target.ticketId, membershipId: staff.membershipId, body: body.body, visibility: "internal", replyToId: target.noteId }),
        ),
      );
      posted = { type: "note", id: note.id };
    }
    await as(request, (tx) => markActivityRead(tx, viewer(request), { ids: [lineId] }));
    return reply.code(201).send(posted);
  });

  /** Adds or takes away my reaction. Anyone who can read the post may react. */
  app.post("/v1/agent/posts/:id/reactions", read, async (request) => {
    const body = z.object({ emoji: z.string().min(1).max(32), on: z.boolean().default(true) }).parse(request.body);
    return as(request, (tx) => reactToPost(tx, viewer(request), postId.parse(request.params).id, body.emoji, body.on));
  });

  /** The direct conversation with these people: the one there is, or a new one. */
  app.post("/v1/agent/direct", write, async (request, reply) => {
    const body = z.object({ member_ids: z.array(z.uuid()).min(1).max(MAX_DIRECT_PEOPLE - 1) }).parse(request.body);
    const found = await as(request, (tx) => openDirect(tx, viewer(request), body.member_ids));
    return reply.code(found.created ? 201 : 200).send(found);
  });

  app.delete("/v1/agent/posts/:id", write, async (request, reply) => {
    await as(request, (tx) => deletePost(tx, viewer(request), postId.parse(request.params).id));
    return reply.code(204).send();
  });

  app.post("/v1/agent/posts/:id/pin", write, async (request, reply) => {
    const body = z.object({ pinned: z.boolean() }).parse(request.body);
    await as(request, (tx) => pinPost(tx, viewer(request), postId.parse(request.params).id, body.pinned));
    return reply.code(204).send();
  });

  app.post("/v1/agent/posts/:id/follow", read, async (request, reply) => {
    const body = z.object({ following: z.boolean() }).parse(request.body);
    await as(request, (tx) => followThread(tx, viewer(request), postId.parse(request.params).id, body.following));
    return reply.code(204).send();
  });

  /** Where a request is being talked about, in channels this person can read. */
  app.get("/v1/agent/tickets/:id/discussions", read, async (request) => ({
    discussions: await as(request, (tx) => discussionsOf(tx, viewer(request), { ticketId: id.parse(request.params).id })),
  }));
  app.get("/v1/agent/incidents/:id/discussions", read, async (request) => ({
    discussions: await as(request, (tx) => discussionsOf(tx, viewer(request), { incidentId: id.parse(request.params).id })),
  }));

  /** Whether this person follows the team's notes on a request, and the way to change it. */
  app.post("/v1/agent/tickets/:id/follow", read, async (request, reply) => {
    const body = z.object({ following: z.boolean() }).parse(request.body);
    const staff = request.staff!;
    await as(request, async (tx) => {
      if ((await tx.query("SELECT 1 FROM tickets WHERE id = $1", [id.parse(request.params).id])).rowCount === 0) return;
      await tx.query(
        `INSERT INTO thread_follows (workspace_id, membership_id, ticket_id, following) VALUES ($1, $2, $3, $4)
         ON CONFLICT (membership_id, ticket_id) WHERE ticket_id IS NOT NULL DO UPDATE SET following = EXCLUDED.following, updated_at = now()`,
        [staff.workspaceId, staff.membershipId, id.parse(request.params).id, body.following],
      );
    });
    return reply.code(204).send();
  });

  // ---- Activity ----
  app.get("/v1/agent/activity", read, async (request) => {
    const query = activityQuery.parse(request.query);
    return listActivity(pool, viewer(request), query);
  });

  app.get("/v1/agent/activity/unread", read, async (request) => ({ unread: await as(request, (tx) => unreadActivity(tx, viewer(request))) }));

  app.post("/v1/agent/activity/read", read, async (request) => {
    const body = readBody.parse(request.body);
    const changed = await as(request, (tx) => markActivityRead(tx, viewer(request), { ids: body.ids, all: body.all, ticketId: body.ticket_id, threadId: body.thread_id, unread: body.unread }));
    return { changed };
  });
}
