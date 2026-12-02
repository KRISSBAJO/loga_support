import {
  enqueueJob,
  enqueueJobIn,
  hashToken,
  JOBS,
  randomToken,
  withTransaction,
  type Pool,
  type SendStaffInvitationPayload,
  type Tx,
} from "@logaxp/db";
import { createStaffSession } from "../lib/auth.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import { hashPassword } from "../lib/secrets.ts";

// How a company builds its own team: who works here (people and invitations)
// and how their work is divided (queues). Every change writes an audit entry.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const INVITATION_DAYS = 7;

async function audit(tx: Tx, actor: Actor, action: string, target: { type: string; id: string }, data: object = {}) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, $4, $5, $6)`,
    [actor.workspaceId, actor.membershipId, action, target.type, target.id, JSON.stringify(data)],
  );
}

// --- People ----------------------------------------------------------------------

export async function peopleOverview(tx: Tx, actor: Actor) {
  const members = await tx.query<{
    id: string;
    display_name: string;
    email: string;
    role: "admin" | "agent";
    custom_role_id: string | null;
    desks: string[];
    created_at: Date;
    deactivated_at: Date | null;
    open_tickets: number;
  }>(
    `SELECT m.id, m.display_name, e.email, m.role, m.custom_role_id, m.desks, m.created_at, m.deactivated_at,
            (SELECT count(*)::int FROM tickets t WHERE t.assignee_id = m.id AND t.status = 'open') AS open_tickets
       FROM staff_memberships m
       JOIN workspace_staff_emails() e ON e.membership_id = m.id
      -- The membership support looks through is not one of the team's people.
      WHERE NOT m.support_visitor
      ORDER BY (m.deactivated_at IS NOT NULL), lower(m.display_name)`,
  );
  const invitations = await tx.query<{
    id: string;
    email: string;
    name: string | null;
    role: "admin" | "agent";
    queues: string[];
    created_at: Date;
    expires_at: Date;
    expired: boolean;
    invited_by: string;
  }>(
    `SELECT i.id, i.email::text AS email, i.display_name AS name, i.role,
            COALESCE((SELECT array_agg(t.name ORDER BY lower(t.name)) FROM teams t WHERE t.id = ANY (i.team_ids)), '{}') AS queues,
            i.created_at, i.expires_at, (i.expires_at <= now()) AS expired,
            m.display_name AS invited_by
       FROM invitations i
       JOIN staff_memberships m ON m.workspace_id = i.workspace_id AND m.id = i.invited_by_membership_id
      WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL
      ORDER BY i.created_at DESC`,
  );
  return {
    members: members.rows.map((member) => ({ ...member, is_you: member.id === actor.membershipId })),
    invitations: invitations.rows,
  };
}

/**
 * Invites someone by email. Inviting an address that already has an open
 * invitation replaces it, so the newest link is the only one that works. The
 * link itself is made by the worker when it sends the email.
 */
export async function inviteTeammate(tx: Tx, actor: Actor, input: { email: string; role: "admin" | "agent" }) {
  const email = input.email.trim().toLowerCase();
  const member = await tx.query(
    `SELECT 1 FROM workspace_staff_emails() e
       JOIN staff_memberships m ON m.id = e.membership_id
      WHERE lower(e.email) = $1 AND m.deactivated_at IS NULL`,
    [email],
  );
  if (member.rowCount) throw new DomainError(409, "already_member", "That person is already on your team.");

  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO invitations (workspace_id, email, role, token_hash, invited_by_membership_id, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6))
     ON CONFLICT (workspace_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL
     DO UPDATE SET role = EXCLUDED.role, token_hash = EXCLUDED.token_hash,
                   invited_by_membership_id = EXCLUDED.invited_by_membership_id,
                   expires_at = EXCLUDED.expires_at, created_at = now()
     RETURNING id`,
    // Nobody holds this first token: the worker replaces it with the one it emails.
    [actor.workspaceId, email, input.role, hashToken(randomToken()), actor.membershipId, INVITATION_DAYS],
  );
  const id = rows[0]!.id;
  await audit(tx, actor, "invitation.sent", { type: "invitation", id }, { role: input.role });
  await enqueueJob(tx, JOBS.sendStaffInvitation, { workspaceId: actor.workspaceId, invitationId: id } satisfies SendStaffInvitationPayload);
  return { id };
}

// --- Inviting many people at once -------------------------------------------------

export const MAX_BULK_INVITES = 2000;
/** Seconds between invitation emails in a long list: two a second, well inside what mail services accept. */
const SEND_SPACING = 0.5;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface BulkInviteRow {
  email: string;
  name?: string | null | undefined;
  /** "admin" or "agent"; left out, the list's own role. */
  role?: string | null | undefined;
  /** Queue names, matched without regard to case; left out, the list's own queues. */
  queues?: string[] | null | undefined;
}
export type BulkOutcome = "invite" | "already_member" | "already_invited" | "invalid_email" | "listed_twice" | "unknown_queue" | "bad_role" | "name_too_long";

/**
 * A whole list of people at once. With `dryRun` nothing is saved: it says what
 * would happen to each line. Otherwise everyone who can be invited is, and the
 * rest are left out with the reason. People already on the team, or already
 * invited, are not sent another email; "resend to everyone waiting" does that.
 * The emails go out steadily, two a second, rather than all at once.
 */
export async function bulkInvite(
  tx: Tx,
  actor: Actor,
  input: { rows: BulkInviteRow[]; role: "admin" | "agent"; teamIds: string[]; dryRun: boolean },
) {
  const teams = await tx.query<{ id: string; name: string }>("SELECT id, name FROM teams");
  const byName = new Map(teams.rows.map((team) => [team.name.trim().toLowerCase(), team.id]));
  const known = new Set(teams.rows.map((team) => team.id));
  if (input.teamIds.some((id) => !known.has(id))) throw new DomainError(422, "unknown_queue", "One of those queues no longer exists.");
  const teamName = new Map(teams.rows.map((team) => [team.id, team.name]));

  const members = new Set(
    (await tx.query<{ email: string }>(
      "SELECT lower(e.email) AS email FROM workspace_staff_emails() e JOIN staff_memberships m ON m.id = e.membership_id WHERE m.deactivated_at IS NULL",
    )).rows.map((row) => row.email),
  );
  const invited = new Set(
    (await tx.query<{ email: string }>("SELECT lower(email::text) AS email FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()")).rows.map(
      (row) => row.email,
    ),
  );

  const seen = new Set<string>();
  const lines = input.rows.map((row, index) => {
    const email = row.email.trim().toLowerCase();
    const name = row.name?.trim() || null;
    const rawRole = row.role?.trim().toLowerCase() || null;
    const role = rawRole === null ? input.role : rawRole === "admin" || rawRole === "administrator" ? "admin" : rawRole === "agent" ? "agent" : null;
    const wanted = row.queues?.map((queue) => queue.trim()).filter(Boolean) ?? [];
    const missing = wanted.filter((queue) => !byName.has(queue.toLowerCase()));
    const teamIds = wanted.length > 0 ? [...new Set(wanted.flatMap((queue) => byName.get(queue.toLowerCase()) ?? []))] : input.teamIds;
    const line = { line: index + 1, email, name, role: role ?? input.role, queues: teamIds.map((id) => teamName.get(id)!), teamIds };
    const outcome = (message: string | null, result: BulkOutcome) => ({ ...line, outcome: result, message });
    if (!EMAIL.test(email) || email.length > 254) return outcome(`"${row.email.trim() || "(blank)"}" is not an email address.`, "invalid_email");
    if (seen.has(email)) return outcome("Already earlier in the list.", "listed_twice");
    seen.add(email);
    if (name && name.length > 120) return outcome("The name is longer than 120 characters.", "name_too_long");
    if (role === null) return outcome(`"${row.role}" is not a role. Use admin or agent.`, "bad_role");
    if (missing.length > 0) return outcome(`No queue is called ${missing.map((queue) => `"${queue}"`).join(", ")}.`, "unknown_queue");
    if (members.has(email)) return outcome("Already on the team.", "already_member");
    if (invited.has(email)) return outcome("Already invited and waiting.", "already_invited");
    return outcome(null, "invite");
  });

  const going = lines.filter((line) => line.outcome === "invite");
  if (!input.dryRun) {
    for (const [index, line] of going.entries()) {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO invitations (workspace_id, email, role, token_hash, invited_by_membership_id, expires_at, display_name, team_ids)
         VALUES ($1, $2, $3, $4, $5, now() + make_interval(days => $6), $7, $8)
         ON CONFLICT (workspace_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL
         DO UPDATE SET role = EXCLUDED.role, token_hash = EXCLUDED.token_hash, invited_by_membership_id = EXCLUDED.invited_by_membership_id,
                       expires_at = EXCLUDED.expires_at, created_at = now(), display_name = EXCLUDED.display_name, team_ids = EXCLUDED.team_ids
         RETURNING id`,
        [actor.workspaceId, line.email, line.role, hashToken(randomToken()), actor.membershipId, INVITATION_DAYS, line.name, line.teamIds.length ? line.teamIds : null],
      );
      await enqueueJobIn(tx, JOBS.sendStaffInvitation, { workspaceId: actor.workspaceId, invitationId: rows[0]!.id } satisfies SendStaffInvitationPayload, index * SEND_SPACING);
    }
    await audit(tx, actor, "invitation.list_sent", { type: "workspace", id: actor.workspaceId }, {
      invited: going.length,
      left_out: lines.length - going.length,
    });
  }
  const counts = {} as Record<BulkOutcome, number>;
  for (const line of lines) counts[line.outcome] = (counts[line.outcome] ?? 0) + 1;
  return {
    dry_run: input.dryRun,
    invited: going.length,
    left_out: lines.length - going.length,
    counts,
    // About how long the emails take to go out.
    sending_seconds: Math.ceil(going.length * SEND_SPACING),
    rows: lines.map(({ teamIds: _teamIds, ...line }) => line),
  };
}

/** Everyone invited who has not joined yet, expired links included: a fresh link each, a full week again, sent steadily. */
export async function resendWaiting(tx: Tx, actor: Actor): Promise<{ sent: number }> {
  const open = await tx.query<{ id: string }>(
    `UPDATE invitations SET expires_at = now() + make_interval(days => $1)
      WHERE accepted_at IS NULL AND revoked_at IS NULL RETURNING id`,
    [INVITATION_DAYS],
  );
  for (const [index, row] of open.rows.entries()) {
    await enqueueJobIn(tx, JOBS.sendStaffInvitation, { workspaceId: actor.workspaceId, invitationId: row.id } satisfies SendStaffInvitationPayload, index * SEND_SPACING);
  }
  if (open.rows.length > 0) await audit(tx, actor, "invitation.resent_all", { type: "workspace", id: actor.workspaceId }, { sent: open.rows.length });
  return { sent: open.rows.length };
}

/** Sends the email again with a fresh link, and gives the invitation a full week again. */
export async function resendInvitation(tx: Tx, actor: Actor, invitationId: string): Promise<void> {
  const open = await tx.query(
    `UPDATE invitations SET expires_at = now() + make_interval(days => $2)
      WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [invitationId, INVITATION_DAYS],
  );
  if (open.rowCount === 0) throw notFound("Invitation");
  await audit(tx, actor, "invitation.resent", { type: "invitation", id: invitationId });
  await enqueueJob(tx, JOBS.sendStaffInvitation, { workspaceId: actor.workspaceId, invitationId } satisfies SendStaffInvitationPayload);
}

/** The link stops working at once. */
export async function revokeInvitation(tx: Tx, actor: Actor, invitationId: string): Promise<void> {
  const revoked = await tx.query(
    "UPDATE invitations SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL",
    [invitationId],
  );
  if (revoked.rowCount === 0) throw notFound("Invitation");
  await audit(tx, actor, "invitation.revoked", { type: "invitation", id: invitationId });
}

/**
 * Changes a teammate's role, removes them, or brings them back. Nobody can
 * change their own access, which also means a workspace can never be left
 * without an administrator: the one making the change is always one.
 */
export async function updateMember(
  tx: Tx,
  actor: Actor,
  memberId: string,
  change: {
    role?: "admin" | "agent" | undefined;
    active?: boolean | undefined;
    desks?: ("customer" | "employee")[] | undefined;
    custom_role_id?: string | null | undefined;
  },
): Promise<void> {
  if (memberId === actor.membershipId) {
    throw new DomainError(422, "own_access", "You cannot change your own access. Ask another administrator.");
  }
  const found = await tx.query<{ role: string; deactivated_at: Date | null }>(
    "SELECT role, deactivated_at FROM staff_memberships WHERE id = $1 FOR UPDATE",
    [memberId],
  );
  const member = found.rows[0];
  if (!member) throw notFound("Teammate");

  if (change.role && change.role !== member.role) {
    // An administrator has every permission, so a custom role would mean nothing: it is dropped.
    await tx.query("UPDATE staff_memberships SET role = $2, custom_role_id = CASE WHEN $2 = 'admin' THEN NULL ELSE custom_role_id END WHERE id = $1", [
      memberId,
      change.role,
    ]);
    await audit(tx, actor, "member.role_changed", { type: "staff_membership", id: memberId }, { from: member.role, to: change.role });
  }
  if (change.custom_role_id !== undefined) {
    if ((change.role ?? member.role) === "admin" && change.custom_role_id !== null) {
      throw new DomainError(422, "admin_has_all", "An administrator already has every permission. Make them an agent to give them a custom role.");
    }
    const role = change.custom_role_id
      ? (await tx.query<{ name: string }>("SELECT name FROM roles WHERE id = $1", [change.custom_role_id])).rows[0]
      : { name: "Agent" };
    if (!role) throw new DomainError(404, "role_not_found", "That role does not exist.");
    await tx.query("UPDATE staff_memberships SET custom_role_id = $2 WHERE id = $1 AND role = 'agent'", [memberId, change.custom_role_id]);
    await audit(tx, actor, "member.custom_role_changed", { type: "staff_membership", id: memberId }, { role: role.name });
  }
  if (change.desks) {
    const desks = [...new Set(change.desks)].sort();
    if (desks.includes("employee") && !(await tx.query<{ on: boolean }>("SELECT employee_desk AS on FROM workspaces")).rows[0]!.on) {
      throw new DomainError(422, "desk_not_enabled", "Turn on the employee desk first.");
    }
    await tx.query("UPDATE staff_memberships SET desks = $2 WHERE id = $1", [memberId, desks]);
    // Leaving the employee desk also takes them off its services.
    if (!desks.includes("employee")) await tx.query("DELETE FROM service_staff WHERE membership_id = $1", [memberId]);
    await audit(tx, actor, "member.desks_changed", { type: "staff_membership", id: memberId }, { desks });
  }
  if (change.active === false && member.deactivated_at === null) {
    await tx.query("UPDATE staff_memberships SET deactivated_at = now() WHERE id = $1", [memberId]);
    // They are signed out everywhere now, not when their session would have run out.
    await tx.query(
      "UPDATE staff_sessions SET revoked_at = now() WHERE workspace_id = $1 AND membership_id = $2 AND revoked_at IS NULL",
      [actor.workspaceId, memberId],
    );
    await tx.query("DELETE FROM team_memberships WHERE membership_id = $1", [memberId]);
    await audit(tx, actor, "member.removed", { type: "staff_membership", id: memberId });
  }
  if (change.active === true && member.deactivated_at !== null) {
    await tx.query("UPDATE staff_memberships SET deactivated_at = NULL WHERE id = $1", [memberId]);
    await audit(tx, actor, "member.restored", { type: "staff_membership", id: memberId });
  }
}

// --- Accepting an invitation (no session yet) ------------------------------------------

const invitationClosed = () =>
  new DomainError(404, "invitation_not_open", "This invitation has expired or was already used. Ask your administrator for a new one.");

export async function lookupInvitation(pool: Pool, token: string) {
  const { rows } = await pool.query<{ workspace_name: string; email: string; role: string; has_account: boolean; display_name: string | null }>(
    "SELECT * FROM staff_invitation_by_token($1)",
    [hashToken(token)],
  );
  const invitation = rows[0];
  if (!invitation) throw invitationClosed();
  return {
    workspace: { name: invitation.workspace_name },
    email: invitation.email,
    role: invitation.role,
    needs_password: !invitation.has_account,
    // The name they were invited by, to start the form with.
    name: invitation.display_name,
  };
}

/** Joins the workspace and signs the person in. The invitation is used up in the same transaction. */
export async function acceptInvitation(pool: Pool, input: { token: string; displayName: string; password?: string | undefined }) {
  const invitation = await lookupInvitation(pool, input.token);
  if (invitation.needs_password && !input.password) {
    throw new DomainError(422, "password_required", "Please choose a password.");
  }
  // Someone who already has an account keeps their password; one typed here is ignored.
  const passwordHash = invitation.needs_password ? await hashPassword(input.password!) : null;

  return withTransaction(pool, async (tx) => {
    let joined;
    try {
      joined = await tx.query<{ staff_user_id: string; workspace_id: string; membership_id: string }>(
        "SELECT * FROM accept_staff_invitation($1, $2, $3)",
        [hashToken(input.token), input.displayName, passwordHash],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "P0001") throw invitationClosed();
      throw error;
    }
    const row = joined.rows[0]!;
    const session = await createStaffSession(tx, { staffUserId: row.staff_user_id, workspaceId: row.workspace_id, membershipId: row.membership_id });
    return { ...session, workspaceId: row.workspace_id };
  });
}

// --- Queues ----------------------------------------------------------------------

/**
 * "Refunds & chargebacks" becomes refunds_chargebacks: the value a connected
 * application sends as a request's category. Null when nothing usable is left.
 */
export function categoryKey(label: string): string | null {
  const key = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z][a-z0-9_]{0,62}$/.test(key) ? key : null;
}

export async function queuesOverview(tx: Tx) {
  const queues = await tx.query<{
    id: string;
    name: string;
    description: string | null;
    color: QueueColor;
    is_fallback: boolean;
    open_count: number;
    member_ids: string[];
    categories: string[];
  }>(
    `SELECT t.id, t.name, t.description, t.color, t.is_fallback,
            (SELECT count(*)::int FROM tickets k WHERE k.team_id = t.id AND k.status = 'open') AS open_count,
            COALESCE((SELECT array_agg(tm.membership_id::text) FROM team_memberships tm WHERE tm.team_id = t.id), '{}') AS member_ids,
            COALESCE((SELECT array_agg(DISTINCT r.category ORDER BY r.category)
                        FROM routing_rules r WHERE r.team_id = t.id AND r.category IS NOT NULL AND r.topic_label IS NULL), '{}') AS categories
       FROM teams t
      ORDER BY t.is_fallback, lower(t.name)`,
  );
  const members = await tx.query<{ id: string; display_name: string; role: string }>(
    "SELECT id, display_name, role FROM staff_memberships WHERE deactivated_at IS NULL ORDER BY lower(display_name)",
  );
  return { queues: queues.rows, members: members.rows };
}

export const QUEUE_COLORS = ["plum", "blue", "teal", "green", "amber", "orange", "rose", "slate"] as const;
export type QueueColor = (typeof QUEUE_COLORS)[number];

export interface QueueInput {
  name?: string | undefined;
  description?: string | null | undefined;
  /** One of QUEUE_COLORS. Left out when a queue is made, it takes the one least used. */
  color?: QueueColor | undefined;
  memberIds?: string[] | undefined;
  /** Topics as people write them; stored as category keys. */
  categories?: string[] | undefined;
  /** True makes this the queue that catches requests no topic matches. */
  fallback?: true | undefined;
}

const nameTaken = (name: string) => new DomainError(409, "queue_name_taken", `You already have a queue called “${name}”.`);

async function applyQueue(tx: Tx, actor: Actor, queueId: string, input: QueueInput): Promise<void> {
  if (input.memberIds) {
    await tx.query("DELETE FROM team_memberships WHERE team_id = $1", [queueId]);
    // Only people who work here now; anything else in the list is ignored.
    await tx.query(
      `INSERT INTO team_memberships (workspace_id, team_id, membership_id)
       SELECT $1, $2, m.id FROM staff_memberships m WHERE m.id = ANY($3::uuid[]) AND m.deactivated_at IS NULL`,
      [actor.workspaceId, queueId, input.memberIds],
    );
  }

  if (input.categories) {
    const keys = [...new Set(input.categories.map((label) => {
      const key = categoryKey(label);
      if (!key) throw new DomainError(422, "invalid_topic", `“${label}” cannot be used as a topic. Use letters and numbers, starting with a letter.`);
      return key;
    }))];
    const clash = await tx.query<{ category: string; name: string }>(
      `SELECT r.category, t.name FROM routing_rules r JOIN teams t ON t.id = r.team_id
        WHERE r.category = ANY($1::text[]) AND r.application_id IS NULL AND r.team_id <> $2 LIMIT 1`,
      [keys, queueId],
    );
    if (clash.rows[0]) {
      throw new DomainError(409, "topic_taken", `“${clash.rows[0].category}” already goes to ${clash.rows[0].name}. A topic can go to one queue only.`);
    }
    await tx.query("DELETE FROM routing_rules WHERE team_id = $1 AND topic_label IS NULL", [queueId]);
    for (const key of keys) {
      await tx.query("INSERT INTO routing_rules (workspace_id, category, team_id) VALUES ($1, $2, $3)", [actor.workspaceId, key, queueId]);
    }
  }

  if (input.fallback) {
    await tx.query("UPDATE teams SET is_fallback = false WHERE is_fallback AND id <> $1", [queueId]);
    await tx.query("UPDATE teams SET is_fallback = true WHERE id = $1", [queueId]);
  }
}

export async function createQueue(tx: Tx, actor: Actor, input: QueueInput & { name: string }) {
  let created;
  try {
    // A savepoint, so a duplicate name does not poison the surrounding transaction.
    await tx.query("SAVEPOINT new_queue");
    created = await tx.query<{ id: string }>(
      "INSERT INTO teams (workspace_id, name, description, color) VALUES ($1, $2, $3, $4) RETURNING id",
      [actor.workspaceId, input.name, input.description ?? null, input.color ?? null],
    );
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      await tx.query("ROLLBACK TO SAVEPOINT new_queue");
      throw nameTaken(input.name);
    }
    throw error;
  }
  const id = created.rows[0]!.id;
  await applyQueue(tx, actor, id, input);
  await audit(tx, actor, "queue.created", { type: "team", id }, { name: input.name });
  return { id };
}

export async function updateQueue(tx: Tx, actor: Actor, queueId: string, input: QueueInput): Promise<void> {
  const found = await tx.query("SELECT 1 FROM teams WHERE id = $1 FOR UPDATE", [queueId]);
  if (found.rowCount === 0) throw notFound("Queue");
  if (input.name !== undefined || input.description !== undefined) {
    try {
      await tx.query("SAVEPOINT rename_queue");
      await tx.query(
        `UPDATE teams SET name = COALESCE($2, name),
                          description = CASE WHEN $3::boolean THEN $4 ELSE description END
          WHERE id = $1`,
        [queueId, input.name ?? null, input.description !== undefined, input.description ?? null],
      );
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        await tx.query("ROLLBACK TO SAVEPOINT rename_queue");
        throw nameTaken(input.name ?? "");
      }
      throw error;
    }
  }
  if (input.color !== undefined) await tx.query("UPDATE teams SET color = $2 WHERE id = $1", [queueId, input.color]);
  await applyQueue(tx, actor, queueId, input);
  await audit(tx, actor, "queue.updated", { type: "team", id: queueId }, { fields: Object.keys(input) });
}

/**
 * Removes a queue. Its requests are not lost: they move to the queue that
 * catches unrouted requests, which is why that one cannot be removed.
 */
export async function deleteQueue(tx: Tx, actor: Actor, queueId: string): Promise<{ moved: number }> {
  const found = await tx.query<{ name: string; is_fallback: boolean }>("SELECT name, is_fallback FROM teams WHERE id = $1 FOR UPDATE", [queueId]);
  const queue = found.rows[0];
  if (!queue) throw notFound("Queue");
  if (queue.is_fallback) {
    throw new DomainError(422, "fallback_queue", "This queue catches requests no topic matches. Give that job to another queue first.");
  }
  const fallback = await tx.query<{ id: string }>("SELECT id FROM teams WHERE is_fallback");
  const fallbackId = fallback.rows[0]?.id;
  if (fallbackId) {
    await tx.query("UPDATE routing_rules SET team_id = $2 WHERE team_id = $1 AND topic_label IS NOT NULL", [queueId, fallbackId]);
  } else if ((await tx.query("SELECT 1 FROM routing_rules WHERE team_id = $1 AND topic_label IS NOT NULL LIMIT 1", [queueId])).rowCount) {
    throw new DomainError(422, "fallback_required", "Choose a catch-all queue before removing a queue with customer support topics.");
  }
  const moved = await tx.query("UPDATE tickets SET team_id = $2 WHERE team_id = $1", [queueId, fallback.rows[0]?.id ?? null]);
  await tx.query("DELETE FROM routing_rules WHERE team_id = $1", [queueId]);
  await tx.query("DELETE FROM team_memberships WHERE team_id = $1", [queueId]);
  await tx.query("DELETE FROM teams WHERE id = $1", [queueId]);
  await audit(tx, actor, "queue.deleted", { type: "team", id: queueId }, { name: queue.name, moved: moved.rowCount });
  return { moved: moved.rowCount ?? 0 };
}
