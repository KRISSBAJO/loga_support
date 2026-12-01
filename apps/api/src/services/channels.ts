import { createHash, randomUUID } from "node:crypto";
import { withWorkspace, type Pool, type Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { alertCards } from "./alerts.ts";

// Channels: where a team talks. Posts, threads one level deep, pins, and
// pointers to the requests and incidents being talked about.
//
// Who may read a channel is decided by the database (migration 0037): every
// query here runs as the signed-in person, so a private channel they are not
// in simply does not exist for them. What is checked here is what they may
// *do*: post, moderate, change a channel.
//
// A post that points at a request stores only the pointer. What a reader sees
// of the request is worked out for that reader each time (see `records`).

export interface Viewer {
  workspaceId: string;
  membershipId: string;
  role: "admin" | "agent";
}

const notFound = (what = "Channel") => new DomainError(404, "not_found", `${what} not found`);
const forbidden = (message: string) => new DomainError(403, "not_allowed", message);

// ---- Mentions ------------------------------------------------------------------
// A mention is written into the text as @[Name](member:<id>) or @[Team](team:<id>),
// by the composer, so a name that happens to follow an @ is never a mention.

const MENTION = /@\[([^\]\n]{1,80})\]\((member|team):([0-9a-f-]{36})\)/g;
/** The most people one team mention may tell. A bigger team is not mentioned as a whole. */
const TEAM_MENTION_LIMIT = 50;

export function parseMentions(body: string): { members: string[]; teams: string[] } {
  const members = new Set<string>();
  const teams = new Set<string>();
  for (const match of body.matchAll(MENTION)) (match[2] === "member" ? members : teams).add(match[3]!);
  return { members: [...members], teams: [...teams] };
}

/** The text with mentions as plain names, for anywhere the markup must not go: a customer, an email. */
export const withoutMentionMarkup = (body: string): string => body.replace(MENTION, "@$1");

/** The people a piece of text mentions, by name or through a team that allows it. Only current staff of this workspace. */
export async function mentionedPeople(tx: Tx, body: string): Promise<string[]> {
  const { members, teams } = parseMentions(body);
  if (members.length === 0 && teams.length === 0) return [];
  const { rows } = await tx.query<{ id: string }>(
    `SELECT m.id FROM staff_memberships m WHERE m.id = ANY ($1::uuid[]) AND m.deactivated_at IS NULL AND NOT m.demo_visitor
      UNION
     SELECT tm.membership_id FROM team_memberships tm
       JOIN teams t ON t.id = tm.team_id AND t.mentionable
       JOIN staff_memberships m ON m.id = tm.membership_id AND m.deactivated_at IS NULL
      WHERE tm.team_id = ANY ($2::uuid[])
        AND (SELECT count(*) FROM team_memberships n WHERE n.team_id = tm.team_id) <= $3`,
    [members, teams, TEAM_MENTION_LIMIT],
  );
  return rows.map((row) => row.id);
}

// ---- Records pointed at ----------------------------------------------------------

export type RecordPreview =
  | { type: "ticket"; id: string; visible: true; reference: string; subject: string; status: string; desk: string }
  | { type: "incident"; id: string; visible: true; title: string; status: string; desk: string }
  | { type: "ticket" | "incident"; id: string; visible: false };

/**
 * What one person may see of the requests and incidents some posts point at.
 * Asked for the whole workspace and then narrowed to this person explicitly,
 * so a request on a desk they work is found whichever desk they are in now,
 * and one they may not see comes back as "not visible" with nothing else.
 */
export async function records(pool: Pool, viewer: Viewer, ticketIds: string[], incidentIds: string[]): Promise<Map<string, RecordPreview>> {
  const found = new Map<string, RecordPreview>();
  for (const id of ticketIds) found.set(id, { type: "ticket", id, visible: false });
  for (const id of incidentIds) found.set(id, { type: "incident", id, visible: false });
  if (found.size === 0) return found;
  await withWorkspace(
    pool,
    viewer.workspaceId,
    async (tx) => {
      const tickets = await tx.query<{ id: string; reference: string; subject: string; status: string; desk: string }>(
        `SELECT t.id, t.reference, t.subject, t.status, t.desk FROM tickets t
          WHERE t.id = ANY ($1::uuid[]) AND staff_can_see($2, t.desk, t.service_id, t.confidential)`,
        [ticketIds, viewer.membershipId],
      );
      for (const row of tickets.rows) found.set(row.id, { type: "ticket", visible: true, ...row });
      const incidents = await tx.query<{ id: string; title: string; status: string; desk: string }>(
        `SELECT i.id, i.title, i.status, i.desk FROM incidents i
          WHERE i.id = ANY ($1::uuid[])
            AND EXISTS (SELECT 1 FROM staff_memberships m WHERE m.id = $2 AND m.deactivated_at IS NULL AND i.desk = ANY (m.desks))`,
        [incidentIds, viewer.membershipId],
      );
      for (const row of incidents.rows) found.set(row.id, { type: "incident", visible: true, ...row });
    },
    { unscoped: true },
  );
  return found;
}

/** Whether this person may point a post at this request or incident: only at what they can see themselves. */
async function mayShare(pool: Pool, viewer: Viewer, ticketId: string | null, incidentId: string | null): Promise<void> {
  const seen = await records(pool, viewer, ticketId ? [ticketId] : [], incidentId ? [incidentId] : []);
  for (const record of seen.values()) if (!record.visible) throw notFound(record.type === "ticket" ? "Request" : "Incident");
}

// ---- Channels ----------------------------------------------------------------------

const cleanName = (raw: string) =>
  raw
    .trim()
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);

interface ChannelRow {
  id: string;
  name: string;
  topic: string | null;
  kind: string;
  visibility: "workspace" | "private";
  team_id: string | null;
  incident_id: string | null;
  archived_at: Date | null;
  created_at: Date;
  my_role: "owner" | "member" | null;
  /** How much of this channel I am told about. Null when I am not a member. */
  my_notify: "all" | "mentions" | "none" | null;
  member_count: number;
  unread: number;
  /** What to call it: its name, or for a direct conversation the other people in it. */
  label: string;
  /** For a direct conversation, the other people in it. */
  direct_with: { id: string; name: string }[] | null;
}

const CHANNEL = `c.id, c.name, c.topic, c.kind, c.visibility, c.team_id, c.incident_id, c.archived_at, c.created_at,
  me.role AS my_role, me.notify AS my_notify, channel_label(c.id, $1) AS label,
  CASE WHEN c.kind = 'direct' THEN COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.display_name) ORDER BY lower(m.display_name))
                                               FROM channel_members n JOIN staff_memberships m ON m.id = n.membership_id
                                              WHERE n.channel_id = c.id AND n.membership_id <> $1), '[]') END AS direct_with,
  (SELECT count(*)::int FROM channel_members n WHERE n.channel_id = c.id) AS member_count,
  CASE WHEN me.membership_id IS NULL THEN 0 ELSE
    (SELECT count(*)::int FROM channel_posts p
      WHERE p.channel_id = c.id AND p.id > me.last_read_post_id AND p.deleted_at IS NULL AND p.author_membership_id IS DISTINCT FROM $1) END AS unread`;
const FROM_CHANNELS = `FROM channels c LEFT JOIN channel_members me ON me.channel_id = c.id AND me.membership_id = $1`;

/** The channels this person is in, then the ones they could join. Archived ones are left out unless asked for. */
export async function listChannels(tx: Tx, viewer: Viewer, includeArchived = false) {
  const { rows } = await tx.query<ChannelRow>(
    `SELECT ${CHANNEL} ${FROM_CHANNELS}
      WHERE ($2 OR c.archived_at IS NULL)
      ORDER BY (me.membership_id IS NULL), c.archived_at IS NOT NULL, c.name`,
    [viewer.membershipId, includeArchived],
  );
  return rows;
}

async function channel(tx: Tx, viewer: Viewer, id: string, lock = false): Promise<ChannelRow> {
  if (lock) await tx.query("SELECT 1 FROM channels WHERE id = $1 FOR UPDATE", [id]);
  const { rows } = await tx.query<ChannelRow>(`SELECT ${CHANNEL} ${FROM_CHANNELS} WHERE c.id = $2`, [viewer.membershipId, id]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

export async function getChannel(tx: Tx, viewer: Viewer, id: string) {
  const found = await channel(tx, viewer, id);
  const members = await tx.query<{ id: string; display_name: string; role: string; active: boolean }>(
    `SELECT m.id, m.display_name, n.role, m.deactivated_at IS NULL AS active
       FROM channel_members n JOIN staff_memberships m ON m.id = n.membership_id
      WHERE n.channel_id = $1 ORDER BY (n.role <> 'owner'), lower(m.display_name)`,
    [id],
  );
  return { ...found, members: members.rows };
}

const mayManage = (viewer: Viewer, found: ChannelRow) => viewer.role === "admin" || found.my_role === "owner";

export interface ChannelInput {
  name?: string | undefined;
  topic?: string | null | undefined;
  kind?: "team" | "cross" | "incident" | undefined;
  visibility?: "workspace" | "private" | undefined;
  team_id?: string | null | undefined;
  member_ids?: string[] | undefined;
}

function checkName(name: string): void {
  if (!name) throw new DomainError(422, "invalid_name", "Give the channel a name of letters and numbers, such as fulfilment or billing-help.");
}

/**
 * Runs a change that sets a channel's name. Names are unique in the database,
 * across the whole workspace, so a private channel someone cannot see still
 * holds its name: the refusal comes from there, not from a look beforehand.
 */
async function namedOnce<T>(name: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    throw new DomainError(409, "name_taken", `There is already a channel called #${name}.`);
  }
}

async function addPeople(tx: Tx, viewer: Viewer, channelId: string, ids: string[], role: "owner" | "member" = "member"): Promise<number> {
  if (ids.length === 0) return 0;
  const added = await tx.query(
    `INSERT INTO channel_members (workspace_id, channel_id, membership_id, role, last_read_post_id)
     SELECT $1, $2, m.id, $4, COALESCE((SELECT max(p.id) FROM channel_posts p WHERE p.channel_id = $2), 0)
       FROM staff_memberships m WHERE m.id = ANY ($3::uuid[]) AND m.deactivated_at IS NULL AND NOT m.demo_visitor
     ON CONFLICT DO NOTHING`,
    [viewer.workspaceId, channelId, ids, role],
  );
  return added.rowCount ?? 0;
}

export async function createChannel(tx: Tx, viewer: Viewer, input: ChannelInput & { name: string }) {
  const name = cleanName(input.name);
  checkName(name);
  if (input.team_id && (await tx.query("SELECT 1 FROM teams WHERE id = $1", [input.team_id])).rowCount === 0) {
    throw new DomainError(422, "unknown_team", "That queue does not exist.");
  }
  // The identifier is made here, not read back: until its maker has been added to it, a private
  // channel is one that even its maker cannot read.
  const id = randomUUID();
  await namedOnce(name, () =>
    tx.query(
      `INSERT INTO channels (id, workspace_id, name, topic, kind, visibility, team_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, viewer.workspaceId, name, input.topic?.trim() || null, input.kind ?? "team", input.visibility ?? "workspace", input.team_id ?? null, viewer.membershipId],
    ),
  );
  await addPeople(tx, viewer, id, [viewer.membershipId], "owner");
  await addPeople(tx, viewer, id, (input.member_ids ?? []).filter((member) => member !== viewer.membershipId));
  // A queue's own channel starts with the queue's people in it.
  if (input.team_id) {
    const team = await tx.query<{ membership_id: string }>("SELECT membership_id FROM team_memberships WHERE team_id = $1", [input.team_id]);
    await addPeople(tx, viewer, id, team.rows.map((row) => row.membership_id));
  }
  return getChannel(tx, viewer, id);
}

const directKept = () => new DomainError(409, "direct_message", "A direct conversation keeps the people it was started with. Start a new one to include someone else.");

export async function updateChannel(tx: Tx, viewer: Viewer, id: string, input: ChannelInput & { archived?: boolean | undefined }) {
  const found = await channel(tx, viewer, id, true);
  if (found.kind === "direct") throw directKept();
  if (!mayManage(viewer, found)) throw forbidden("Only a channel's owner or a workspace administrator can change it.");
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    checkName(name);
    if (name !== found.name) await namedOnce(name, () => tx.query("UPDATE channels SET name = $2 WHERE id = $1", [id, name]));
  }
  if (input.topic !== undefined) await tx.query("UPDATE channels SET topic = $2 WHERE id = $1", [id, input.topic?.trim() || null]);
  if (input.visibility !== undefined) await tx.query("UPDATE channels SET visibility = $2 WHERE id = $1", [id, input.visibility]);
  if (input.archived === true && !found.archived_at) await tx.query("UPDATE channels SET archived_at = now() WHERE id = $1", [id]);
  if (input.archived === false && found.archived_at) {
    await namedOnce(found.name, () => tx.query("UPDATE channels SET archived_at = NULL WHERE id = $1", [id]));
  }
  return getChannel(tx, viewer, id);
}

export const MAX_DIRECT_PEOPLE = 8;

/**
 * The direct conversation between this person and others: the one they already
 * have, or a new one. The same people always come back to the same
 * conversation, because its name is made from who is in it.
 */
export async function openDirect(tx: Tx, viewer: Viewer, others: string[]) {
  const people = [...new Set([viewer.membershipId, ...others])].sort();
  if (people.length < 2) throw new DomainError(422, "direct_needs_someone", "Choose who to message.");
  if (people.length > MAX_DIRECT_PEOPLE) throw new DomainError(422, "direct_too_many", `A direct conversation is for at most ${MAX_DIRECT_PEOPLE} people. Make a channel for more.`);
  const found = await tx.query("SELECT 1 FROM staff_memberships WHERE id = ANY ($1::uuid[]) AND deactivated_at IS NULL AND NOT support_visitor AND NOT demo_visitor", [people]);
  if (found.rowCount !== people.length) throw new DomainError(422, "unknown_member", "One of those people is not on the team.");
  const name = `dm-${createHash("sha256").update(people.join(",")).digest("hex").slice(0, 16)}`;
  const existing = await tx.query<{ id: string }>("SELECT id FROM channels WHERE kind = 'direct' AND name = $1 AND archived_at IS NULL", [name]);
  if (existing.rows[0]) return { ...(await getChannel(tx, viewer, existing.rows[0].id)), created: false };
  const id = randomUUID();
  await tx.query("SAVEPOINT direct");
  try {
    await tx.query(
      `INSERT INTO channels (id, workspace_id, name, kind, visibility, created_by) VALUES ($1, $2, $3, 'direct', 'private', $4)`,
      [id, viewer.workspaceId, name, viewer.membershipId],
    );
    await tx.query("RELEASE SAVEPOINT direct");
  } catch (error) {
    // Two people started it at the same moment: there is one, and it is theirs.
    if ((error as { code?: string }).code !== "23505") throw error;
    await tx.query("ROLLBACK TO SAVEPOINT direct");
    const raced = await tx.query<{ id: string }>("SELECT id FROM channels WHERE kind = 'direct' AND name = $1 AND archived_at IS NULL", [name]);
    return { ...(await getChannel(tx, viewer, raced.rows[0]!.id)), created: false };
  }
  await addPeople(tx, viewer, id, people);
  return { ...(await getChannel(tx, viewer, id)), created: true };
}

/** Joins a channel anyone on the team may read. A private one is joined by being added. */
export async function joinChannel(tx: Tx, viewer: Viewer, id: string): Promise<void> {
  const found = await channel(tx, viewer, id, true);
  if (found.archived_at) throw new DomainError(409, "archived", "This channel is archived.");
  await addPeople(tx, viewer, id, [viewer.membershipId]);
}

export async function leaveChannel(tx: Tx, viewer: Viewer, id: string): Promise<void> {
  const found = await channel(tx, viewer, id, true);
  // Leaving would only bring it back the next time the same people talk: mute it instead.
  if (found.kind === "direct") throw new DomainError(409, "direct_message", "A direct conversation cannot be left. Mute it to stop being told about it.");
  await removeFrom(tx, id, viewer.membershipId);
}

/** Takes someone out. A channel that still has people is never left without an owner. */
async function removeFrom(tx: Tx, channelId: string, membershipId: string): Promise<void> {
  const removed = await tx.query<{ role: string }>("DELETE FROM channel_members WHERE channel_id = $1 AND membership_id = $2 RETURNING role", [channelId, membershipId]);
  if (removed.rows[0]?.role !== "owner") return;
  await tx.query(
    `UPDATE channel_members SET role = 'owner'
      WHERE channel_id = $1 AND NOT EXISTS (SELECT 1 FROM channel_members o WHERE o.channel_id = $1 AND o.role = 'owner')
        AND membership_id = (SELECT membership_id FROM channel_members WHERE channel_id = $1 ORDER BY joined_at LIMIT 1)`,
    [channelId],
  );
}

export async function setMember(tx: Tx, viewer: Viewer, id: string, input: { membershipId: string; role?: "owner" | "member" | undefined; remove?: boolean | undefined }) {
  const found = await channel(tx, viewer, id, true);
  if (found.kind === "direct") throw directKept();
  // Anyone in a channel the whole team can read may bring a colleague in. Everything else is the owner's.
  const adding = !input.remove && input.role === undefined;
  if (!(mayManage(viewer, found) || (adding && found.visibility === "workspace" && found.my_role))) {
    throw forbidden("Only a channel's owner or a workspace administrator can do that.");
  }
  if (input.remove) await removeFrom(tx, id, input.membershipId);
  else if ((await addPeople(tx, viewer, id, [input.membershipId], input.role ?? "member")) === 0 && input.role) {
    await tx.query("UPDATE channel_members SET role = $3 WHERE channel_id = $1 AND membership_id = $2", [id, input.membershipId, input.role]);
    await tx.query(
      `UPDATE channel_members SET role = 'owner' WHERE channel_id = $1 AND membership_id = $2
          AND NOT EXISTS (SELECT 1 FROM channel_members o WHERE o.channel_id = $1 AND o.role = 'owner')`,
      [id, input.membershipId],
    );
  }
  return getChannel(tx, viewer, id);
}

// ---- Posts and threads ----------------------------------------------------------------

interface PostRow {
  id: string;
  channel_id: string;
  parent_id: string | null;
  author_id: string | null;
  author_name: string | null;
  body: string | null;
  ticket_id: string | null;
  incident_id: string | null;
  created_at: Date;
  edited_at: Date | null;
  deleted: boolean;
  pinned_at: Date | null;
  reply_count: number;
  last_reply_at: Date | null;
  following: boolean;
  /** The connected app that sent it, when no person did. */
  app: { id: string; name: string; icon: string } | null;
  /** What a line written by the system is about: "resolved", "acknowledged". */
  app_event: string | null;
  via_slack: boolean;
  alert_id: string | null;
  /** The alert this post is the conversation about, as it stands now. */
  alert?: Record<string, unknown> | null;
  /** Each emoji once, with how many, whether I am one of them and who. */
  reactions: { emoji: string; count: number; mine: boolean; people: string[] }[];
  /** The call this post is the card for. */
  call: { id: string; title: string; join_url: string; started_at: Date; invited: number } | null;
}

const POST = `p.id::text AS id, p.channel_id, p.parent_id::text AS parent_id, p.author_membership_id AS author_id, a.display_name AS author_name,
  CASE WHEN p.deleted_at IS NULL THEN p.body END AS body,
  CASE WHEN p.deleted_at IS NULL THEN p.ticket_id END AS ticket_id, CASE WHEN p.deleted_at IS NULL THEN p.incident_id END AS incident_id,
  p.created_at, p.edited_at, p.deleted_at IS NOT NULL AS deleted, p.pinned_at,
  (SELECT count(*)::int FROM channel_posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL) AS reply_count,
  (SELECT max(r.created_at) FROM channel_posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL) AS last_reply_at,
  follows_thread($1, COALESCE(p.parent_id, p.id)) AS following,
  CASE WHEN g.id IS NOT NULL THEN json_build_object('id', g.id, 'name', g.name, 'icon', g.icon) END AS app,
  p.app_event, p.via_slack, CASE WHEN p.deleted_at IS NULL THEN p.alert_id END AS alert_id,
  CASE WHEN p.call_id IS NOT NULL AND p.deleted_at IS NULL THEN (SELECT json_build_object('id', k.id, 'title', k.title, 'join_url', k.join_url, 'started_at', k.created_at, 'invited', k.invited) FROM calls k WHERE k.id = p.call_id) END AS call,
  COALESCE((SELECT json_agg(json_build_object('emoji', x.emoji, 'count', x.n, 'mine', x.mine, 'people', x.people) ORDER BY x.first)
              FROM (SELECT r.emoji, count(*)::int AS n, bool_or(r.membership_id = $1) AS mine,
                           array_agg(m.display_name ORDER BY r.created_at) AS people, min(r.created_at) AS first
                      FROM post_reactions r JOIN staff_memberships m ON m.id = r.membership_id
                     WHERE r.post_id = p.id AND p.deleted_at IS NULL GROUP BY r.emoji) x), '[]') AS reactions`;
const FROM_POSTS = `FROM channel_posts p LEFT JOIN staff_memberships a ON a.id = p.author_membership_id LEFT JOIN integrations g ON g.id = p.integration_id`;

/** Puts each alert's card on the post that is its conversation. Read as this person, in their transaction. */
async function withAlerts(tx: Tx, posts: PostRow[]): Promise<PostRow[]> {
  const cards = await alertCards(tx, [...new Set(posts.filter((post) => post.alert_id && !post.parent_id).map((post) => post.alert_id!))]);
  return posts.map((post) => ({ ...post, alert: post.alert_id && !post.parent_id ? (cards.get(post.alert_id) ?? null) : null }));
}

async function withRecords(pool: Pool, viewer: Viewer, posts: PostRow[]) {
  const seen = await records(
    pool,
    viewer,
    [...new Set(posts.map((post) => post.ticket_id).filter((id): id is string => id !== null))],
    [...new Set(posts.map((post) => post.incident_id).filter((id): id is string => id !== null))],
  );
  return posts.map(({ ticket_id: ticketId, incident_id: incidentId, ...post }) => ({ ...post, record: seen.get(ticketId ?? incidentId ?? "") ?? null }));
}

/** A channel's posts, newest first, a page at a time, and what is pinned. Replies are read with their thread. */
export async function listPosts(pool: Pool, viewer: Viewer, channelId: string, options: { before?: string | undefined; limit?: number | undefined } = {}) {
  const limit = Math.min(100, Math.max(1, options.limit ?? 40));
  const { posts, pinned } = await withWorkspace(pool, viewer.workspaceId, async (tx) => {
    await channel(tx, viewer, channelId);
    const page = await tx.query<PostRow>(
      `SELECT ${POST} ${FROM_POSTS}
        WHERE p.channel_id = $2 AND p.parent_id IS NULL AND ($3::bigint IS NULL OR p.id < $3)
          -- A removed post stays only where a thread still hangs from it.
          AND (p.deleted_at IS NULL OR EXISTS (SELECT 1 FROM channel_posts r WHERE r.parent_id = p.id AND r.deleted_at IS NULL))
        ORDER BY p.id DESC LIMIT $4`,
      [viewer.membershipId, channelId, options.before ?? null, limit + 1],
    );
    const pins = await tx.query<PostRow>(
      `SELECT ${POST} ${FROM_POSTS} WHERE p.channel_id = $2 AND p.pinned_at IS NOT NULL AND p.deleted_at IS NULL ORDER BY p.pinned_at DESC LIMIT 20`,
      [viewer.membershipId, channelId],
    );
    return { posts: await withAlerts(tx, page.rows), pinned: await withAlerts(tx, pins.rows) };
  });
  const more = posts.length > limit;
  const shown = await withRecords(pool, viewer, [...posts.slice(0, limit), ...pinned]);
  return { posts: shown.slice(0, Math.min(posts.length, limit)), pinned: shown.slice(Math.min(posts.length, limit)), next: more ? posts[limit - 1]!.id : null };
}

/** One thread: the post it hangs from, and the replies, oldest first. */
export async function getThread(pool: Pool, viewer: Viewer, postId: string) {
  const rows = await withWorkspace(pool, viewer.workspaceId, async (tx) => {
    const found = await tx.query<PostRow>(
      `SELECT ${POST} ${FROM_POSTS}
        WHERE p.id = (SELECT COALESCE(q.parent_id, q.id) FROM channel_posts q WHERE q.id = $2)
           OR p.parent_id = (SELECT COALESCE(q.parent_id, q.id) FROM channel_posts q WHERE q.id = $2)
        ORDER BY p.id`,
      [viewer.membershipId, postId],
    );
    return withAlerts(tx, found.rows);
  });
  if (rows.length === 0) throw notFound("Post");
  const [root, ...replies] = await withRecords(pool, viewer, rows);
  return { post: root!, replies: replies.filter((reply) => !reply.deleted) };
}

export interface PostInput {
  body: string;
  parentId?: string | undefined;
  ticketId?: string | undefined;
  incidentId?: string | undefined;
}

/**
 * Says something in a channel, or answers a post. Mentions and replies reach
 * the Activity inbox of people who can read the channel. Nothing here touches
 * a request the post points at: talking about it is not owning it.
 */
export async function createPost(pool: Pool, viewer: Viewer, channelId: string, input: PostInput): Promise<{ id: string }> {
  if (input.ticketId || input.incidentId) await mayShare(pool, viewer, input.ticketId ?? null, input.incidentId ?? null);
  return withWorkspace(pool, viewer.workspaceId, async (tx) => {
    const found = await channel(tx, viewer, channelId);
    if (found.archived_at) throw new DomainError(409, "archived", "This channel is archived. Nothing more can be posted in it.");
    // Speaking in a channel the whole team can read joins it. A private one must be joined first.
    if (!found.my_role) {
      if (found.visibility !== "workspace") throw forbidden("You are not a member of this channel.");
      await addPeople(tx, viewer, channelId, [viewer.membershipId]);
    }
    let rootId: string | null = null;
    if (input.parentId) {
      const parent = await tx.query<{ root: string }>("SELECT COALESCE(parent_id, id)::text AS root FROM channel_posts WHERE id = $1 AND channel_id = $2", [input.parentId, channelId]);
      if (!parent.rows[0]) throw notFound("Post");
      rootId = parent.rows[0].root;
    }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO channel_posts (workspace_id, channel_id, parent_id, author_membership_id, body, ticket_id, incident_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::text AS id`,
      [viewer.workspaceId, channelId, rootId, viewer.membershipId, input.body, input.ticketId ?? null, input.incidentId ?? null],
    );
    const id = inserted.rows[0]!.id;
    const thread = rootId ?? id;
    // The author has read their own words.
    await tx.query("UPDATE channel_members SET last_read_post_id = GREATEST(last_read_post_id, $3) WHERE channel_id = $1 AND membership_id = $2", [channelId, viewer.membershipId, id]);

    // A direct conversation: everyone else in it is told, as one line that counts the messages.
    if (found.kind === "direct") {
      await tx.query(
        `SELECT add_activity(n.membership_id, 'mention', $2, $3, NULL, NULL, $1, $4, NULL)
           FROM channel_members n WHERE n.channel_id = $1 AND n.membership_id <> $2 AND n.notify <> 'none'`,
        [channelId, viewer.membershipId, `direct:${channelId}`, id],
      );
      return { id };
    }
    // Who is told. Mentioned people, if the channel is one they can read; then, for a reply, everyone following the thread.
    const mentioned = await mentionedPeople(tx, input.body);
    // Being mentioned in a thread follows it, so the answers that come after reach them too.
    await tx.query(
      `INSERT INTO thread_follows (workspace_id, membership_id, post_id, following)
       SELECT $1, m, $2, true FROM unnest($3::uuid[]) AS m ON CONFLICT DO NOTHING`,
      [viewer.workspaceId, thread, mentioned],
    );
    await tx.query(
      `SELECT add_activity(m.id, 'mention', $2, $3, NULL, NULL, $4, $5, NULL)
         FROM staff_memberships m
        WHERE m.id = ANY ($1::uuid[])
          AND ($6 = 'workspace' OR EXISTS (SELECT 1 FROM channel_members n WHERE n.channel_id = $4 AND n.membership_id = m.id))`,
      [mentioned, viewer.membershipId, `post:${thread}`, channelId, id, found.visibility],
    );
    if (rootId) {
      await tx.query(
        `SELECT add_activity(f.membership_id, 'reply', $2, $3, NULL, NULL, $4, $5, NULL)
           FROM thread_followers($1) f
          WHERE f.membership_id <> ALL ($6::uuid[])
            AND ($7 = 'workspace' OR EXISTS (SELECT 1 FROM channel_members n WHERE n.channel_id = $4 AND n.membership_id = f.membership_id))`,
        [rootId, viewer.membershipId, `post:${thread}`, channelId, id, mentioned, found.visibility],
      );
    }
    return { id };
  });
}

async function ownPost(tx: Tx, viewer: Viewer, postId: string) {
  const { rows } = await tx.query<{ id: string; channel_id: string; author_membership_id: string | null; deleted_at: Date | null }>(
    "SELECT id::text AS id, channel_id, author_membership_id, deleted_at FROM channel_posts WHERE id = $1 FOR UPDATE",
    [postId],
  );
  if (!rows[0] || rows[0].deleted_at) throw notFound("Post");
  return { post: rows[0], channel: await channel(tx, viewer, rows[0].channel_id) };
}

/**
 * Changes a post: its words, the request or incident it points to, or both.
 * `record` null takes the link away. Only its author may. Check the record can
 * be shared with `mayShareRecord` first: that reads outside this transaction.
 */
export async function editPost(
  tx: Tx,
  viewer: Viewer,
  postId: string,
  change: { body?: string | undefined; record?: { ticketId: string | null; incidentId: string | null } | null | undefined },
): Promise<void> {
  const { post } = await ownPost(tx, viewer, postId);
  if (post.author_membership_id !== viewer.membershipId) throw forbidden("Only its author can change a post.");
  if (change.body !== undefined) await tx.query("UPDATE channel_posts SET body = $2, edited_at = now() WHERE id = $1", [postId, change.body]);
  if (change.record !== undefined) {
    try {
      await tx.query("SAVEPOINT record_link");
      await tx.query("UPDATE channel_posts SET ticket_id = $2, incident_id = $3, edited_at = now() WHERE id = $1", [
        postId,
        change.record?.ticketId ?? null,
        change.record?.incidentId ?? null,
      ]);
      await tx.query("RELEASE SAVEPOINT record_link");
    } catch (error) {
      // A record from another workspace, or one that no longer exists.
      if ((error as { code?: string }).code !== "23503") throw error;
      await tx.query("ROLLBACK TO SAVEPOINT record_link");
      throw notFound(change.record?.ticketId ? "Request" : "Incident");
    }
  }
}

/** Where an Activity line can be answered from a notification: a channel post, or a team-only note on a request. */
export async function replyTarget(tx: Tx, viewer: Viewer, activityId: string) {
  const { rows } = await tx.query<{ kind: string; ticket_id: string | null; message_id: string | null; channel_id: string | null; post_id: string | null; thread_id: string | null; top_level: boolean; channel_kind: string | null }>(
    `SELECT a.kind, a.ticket_id, a.message_id, a.channel_id, a.post_id::text AS post_id, COALESCE(p.parent_id, p.id)::text AS thread_id,
            p.parent_id IS NULL AS top_level, c.kind AS channel_kind
       FROM activity_items a LEFT JOIN channel_posts p ON p.id = a.post_id LEFT JOIN channels c ON c.id = a.channel_id
      WHERE a.id = $1 AND a.membership_id = $2`,
    [activityId, viewer.membershipId],
  );
  const line = rows[0];
  if (!line) throw notFound("Activity line");
  const cannot = () => new DomainError(409, "reply_in_desk", "This one is answered in the desk, not from a notification.");
  if (line.kind !== "mention" && line.kind !== "reply") throw cannot();
  if (line.channel_id && line.post_id) {
    // In a direct conversation, a message is answered in the conversation; anywhere else, in its thread.
    const parentId = line.channel_kind === "direct" && line.top_level ? undefined : (line.thread_id ?? undefined);
    return { type: "post" as const, channelId: line.channel_id, parentId };
  }
  if (line.ticket_id && line.message_id) return { type: "note" as const, ticketId: line.ticket_id, noteId: line.message_id };
  throw cannot();
}

/** Emoji only: one picture, with the joiners and skin tones that make it. */
const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\u200d|\ufe0f)+$/u;
export const MAX_REACTION_KINDS = 20;

/** Adds or takes away this person's reaction to a post. Returns the post's reactions as they now stand. */
export async function reactToPost(tx: Tx, viewer: Viewer, postId: string, emoji: string, on: boolean) {
  const clean = emoji.trim();
  if (!EMOJI.test(clean) || /^[0-9#*]+$/.test(clean) || clean.length > 16) throw new DomainError(422, "not_an_emoji", "React with an emoji.");
  const { channel: found } = await ownPost(tx, viewer, postId);
  if (found.archived_at) throw new DomainError(409, "archived", "This channel is archived.");
  if (on) {
    const kinds = await tx.query<{ n: number; has: boolean }>("SELECT count(DISTINCT emoji)::int AS n, bool_or(emoji = $2) AS has FROM post_reactions WHERE post_id = $1", [postId, clean]);
    if (!kinds.rows[0]!.has && kinds.rows[0]!.n >= MAX_REACTION_KINDS) throw new DomainError(422, "too_many_reactions", "This post already has as many different reactions as it can take.");
    await tx.query("INSERT INTO post_reactions (workspace_id, post_id, membership_id, emoji) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [
      viewer.workspaceId, postId, viewer.membershipId, clean,
    ]);
  } else {
    await tx.query("DELETE FROM post_reactions WHERE post_id = $1 AND membership_id = $2 AND emoji = $3", [postId, viewer.membershipId, clean]);
  }
  const reactions = await tx.query<{ emoji: string; count: number; mine: boolean; people: string[] }>(
    `SELECT r.emoji, count(*)::int AS count, bool_or(r.membership_id = $2) AS mine, array_agg(m.display_name ORDER BY r.created_at) AS people
       FROM post_reactions r JOIN staff_memberships m ON m.id = r.membership_id
      WHERE r.post_id = $1 GROUP BY r.emoji ORDER BY min(r.created_at)`,
    [postId, viewer.membershipId],
  );
  return { reactions: reactions.rows };
}

/** Whether this person may point a post at a request or incident: one they can open. */
export const mayShareRecord = (pool: Pool, viewer: Viewer, ticketId: string | null, incidentId: string | null) => mayShare(pool, viewer, ticketId, incidentId);

/** Removes a post's words. Its author may, and so may the channel's owner or an administrator, as moderation. */
export async function deletePost(tx: Tx, viewer: Viewer, postId: string): Promise<void> {
  const found = await ownPost(tx, viewer, postId);
  if (found.post.author_membership_id !== viewer.membershipId && !mayManage(viewer, found.channel)) {
    throw forbidden("Only its author, the channel's owner or a workspace administrator can remove a post.");
  }
  await tx.query("UPDATE channel_posts SET body = NULL, ticket_id = NULL, incident_id = NULL, deleted_at = now(), deleted_by = $2, pinned_at = NULL, pinned_by = NULL WHERE id = $1", [
    postId,
    viewer.membershipId,
  ]);
  // Nobody is left with a line in their inbox that leads to nothing.
  await tx.query("SELECT clear_activity($1, NULL)", [postId]);
}

export async function pinPost(tx: Tx, viewer: Viewer, postId: string, pinned: boolean): Promise<void> {
  const found = await ownPost(tx, viewer, postId);
  if (!found.channel.my_role && viewer.role !== "admin") throw forbidden("Join the channel to pin something in it.");
  await tx.query("UPDATE channel_posts SET pinned_at = CASE WHEN $2 THEN COALESCE(pinned_at, now()) END, pinned_by = CASE WHEN $2 THEN $3::uuid END WHERE id = $1", [
    postId,
    pinned,
    viewer.membershipId,
  ]);
}

/** Says this person has seen a channel up to here. Their unread lines for what they have now seen are cleared with it. */
export async function markChannelRead(tx: Tx, viewer: Viewer, channelId: string, postId?: string | undefined): Promise<void> {
  await channel(tx, viewer, channelId);
  await tx.query(
    `UPDATE channel_members SET last_read_post_id = GREATEST(last_read_post_id, COALESCE($3::bigint, (SELECT max(id) FROM channel_posts WHERE channel_id = $1), 0))
      WHERE channel_id = $1 AND membership_id = $2`,
    [channelId, viewer.membershipId, postId ?? null],
  );
}

export async function followThread(tx: Tx, viewer: Viewer, postId: string, following: boolean): Promise<void> {
  const root = await tx.query<{ root: string }>("SELECT COALESCE(parent_id, id)::text AS root FROM channel_posts WHERE id = $1", [postId]);
  if (!root.rows[0]) throw notFound("Post");
  await tx.query(
    `INSERT INTO thread_follows (workspace_id, membership_id, post_id, following) VALUES ($1, $2, $3, $4)
     ON CONFLICT (membership_id, post_id) WHERE post_id IS NOT NULL DO UPDATE SET following = EXCLUDED.following, updated_at = now()`,
    [viewer.workspaceId, viewer.membershipId, root.rows[0].root, following],
  );
}

/** Where a request or an incident is being talked about, in channels this person can read. */
export async function discussionsOf(tx: Tx, viewer: Viewer, record: { ticketId?: string; incidentId?: string }) {
  // Asked about a record this person may not see: there is nothing to say about it.
  const seen = record.ticketId
    ? await tx.query("SELECT 1 FROM tickets WHERE id = $1", [record.ticketId])
    : await tx.query("SELECT 1 FROM incidents WHERE id = $1", [record.incidentId ?? null]);
  if (seen.rowCount === 0) return [];
  const { rows } = await tx.query(
    `SELECT p.id::text AS id, COALESCE(p.parent_id, p.id)::text AS thread_id, c.id AS channel_id, c.name AS channel_name, c.visibility,
            a.display_name AS author_name, left(p.body, 240) AS excerpt, p.created_at,
            (SELECT count(*)::int FROM channel_posts r WHERE r.parent_id = COALESCE(p.parent_id, p.id) AND r.deleted_at IS NULL) AS reply_count
       FROM channel_posts p
       JOIN channels c ON c.id = p.channel_id
       LEFT JOIN staff_memberships a ON a.id = p.author_membership_id
      WHERE p.deleted_at IS NULL AND (p.ticket_id = $1 OR p.incident_id = $2)
      ORDER BY p.id DESC LIMIT 50`,
    [record.ticketId ?? null, record.incidentId ?? null],
  );
  return rows;
}
