import type { Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";

// Agent desk data that is not a ticket: teammates and saved replies.

export async function listMembers(tx: Tx) {
  const { rows } = await tx.query<{ id: string; display_name: string; role: string }>(
    `SELECT id, display_name, role
       FROM staff_memberships
      WHERE deactivated_at IS NULL AND COALESCE(current_desk(), 'customer') = ANY (desks)
      ORDER BY display_name`,
  );
  return rows;
}

export async function listSavedReplies(tx: Tx) {
  const { rows } = await tx.query<{ id: string; title: string; body: string }>(
    "SELECT id, title, body FROM saved_replies ORDER BY title",
  );
  return rows;
}

export async function createSavedReply(
  tx: Tx,
  input: { workspaceId: string; membershipId: string; title: string; body: string },
) {
  const { rows } = await tx.query<{ id: string; title: string; body: string }>(
    `INSERT INTO saved_replies (workspace_id, title, body, created_by_membership_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, title) DO NOTHING
     RETURNING id, title, body`,
    [input.workspaceId, input.title, input.body, input.membershipId],
  );
  const created = rows[0];
  if (!created) {
    throw new DomainError(409, "saved_reply_exists", "A saved reply with this title already exists.");
  }
  return created;
}

export async function deleteSavedReply(tx: Tx, id: string): Promise<void> {
  const deleted = await tx.query("DELETE FROM saved_replies WHERE id = $1", [id]);
  if (deleted.rowCount === 0) throw notFound("Saved reply");
}
