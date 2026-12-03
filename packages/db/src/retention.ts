import { withWorkspace, type Pool, type Tx } from "./index.ts";
import type { ObjectStore } from "./objectStore.ts";

// Retention: removing what people wrote once a workspace no longer wants to
// keep it. Run by the worker. It lives here because the worker and the API's
// preview must agree exactly on which requests are due.

/** A changed period waits this long before it removes anything. */
export const RETENTION_GRACE_HOURS = 24;
/** What a removed request's subject line reads. */
export const PURGED_SUBJECT = "Removed under the retention period";
const BATCH = 200;

/** Requests due for removal under a period of `months`: closed, and untouched for that long. */
const DUE = `status = 'closed' AND purged_at IS NULL AND updated_at <= now() - make_interval(months => $1)`;

/** How many requests a period would remove if it applied this minute, and the oldest of them. */
export async function retentionPreview(tx: Tx, months: number): Promise<{ requests: number; oldest: Date | null }> {
  const { rows } = await tx.query<{ requests: number; oldest: Date | null }>(`SELECT count(*)::int AS requests, min(created_at) AS oldest FROM tickets WHERE ${DUE}`, [months]);
  return rows[0]!;
}

interface Swept {
  requests: number;
  files: number;
  customers: number;
}

/**
 * One batch for one workspace, in one transaction. Returns what was removed
 * and the stored files to delete once the transaction has committed.
 */
async function sweep(tx: Tx, workspaceId: string, months: number): Promise<Swept & { keys: string[] }> {
  const due = await tx.query<{ id: string }>(`SELECT id FROM tickets WHERE ${DUE} ORDER BY updated_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`, [months]);
  const ids = due.rows.map((row) => row.id);
  if (ids.length === 0) return { requests: 0, files: 0, customers: 0, keys: [] };

  // Everything anyone wrote in them: the team's replies and notes quote the customer.
  await tx.query("UPDATE messages SET body = NULL, redacted_at = COALESCE(redacted_at, now()) WHERE ticket_id = ANY ($1) AND body IS NOT NULL", [ids]);
  await tx.query("DELETE FROM ticket_context_snapshots WHERE ticket_id = ANY ($1)", [ids]);
  await tx.query("DELETE FROM inbound_emails WHERE ticket_id = ANY ($1)", [ids]);
  await tx.query("DELETE FROM knowledge_gaps WHERE ticket_id = ANY ($1)", [ids]);
  // A rating's score stays for the reports; what the customer wrote does not.
  await tx.query("UPDATE satisfaction_ratings SET comment = NULL, token_hash = NULL WHERE ticket_id = ANY ($1)", [ids]);
  const files = await tx.query<{ storage_key: string }>("DELETE FROM attachments WHERE ticket_id = ANY ($1) RETURNING storage_key", [ids]);
  await tx.query(
    `UPDATE tickets SET subject = $2, custom_fields = '{}'::jsonb, form_values = '[]'::jsonb, purged_at = now(), version = version + 1
      WHERE id = ANY ($1)`,
    [ids, PURGED_SUBJECT],
  );
  await tx.query(
    `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type) SELECT $1, id, 'ticket.purged', 'system' FROM unnest($2::uuid[]) AS id`,
    [workspaceId, ids],
  );

  // A customer none of whose requests still holds anything is forgotten too:
  // their name, their email address and every way they could sign in.
  const forgotten = await tx.query<{ id: string }>(
    `SELECT DISTINCT c.id FROM contacts c JOIN tickets t ON t.contact_id = c.id
      WHERE t.id = ANY ($1) AND c.erased_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.contact_id = c.id)
        AND NOT EXISTS (SELECT 1 FROM tickets x WHERE x.contact_id = c.id AND x.purged_at IS NULL)`,
    [ids],
  );
  const contacts = forgotten.rows.map((row) => row.id);
  if (contacts.length > 0) {
    for (const table of ["portal_sessions", "portal_login_tokens", "contact_identities", "channel_identities", "organization_memberships"]) {
      await tx.query(`DELETE FROM ${table} WHERE contact_id = ANY ($1)`, [contacts]);
    }
    await tx.query("UPDATE notifications SET status = 'suppressed' WHERE contact_id = ANY ($1) AND status = 'pending'", [contacts]);
    await tx.query(
      `UPDATE contacts SET email = NULL, display_name = NULL, phone = NULL, email_undeliverable_at = NULL, email_undeliverable_reason = NULL, erased_at = now()
        WHERE id = ANY ($1)`,
      [contacts],
    );
  }

  // That it happened and how much, and nothing about whom.
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, action, target_type, target_id, data)
     VALUES ($1, 'system', 'retention.applied', 'workspace', $1, $2)`,
    [workspaceId, JSON.stringify({ months, requests: ids.length, files: files.rowCount ?? 0, customers: contacts.length })],
  );
  return { requests: ids.length, files: files.rowCount ?? 0, customers: contacts.length, keys: files.rows.map((row) => row.storage_key) };
}

/**
 * The worker's sweep. For every workspace with a retention period that has
 * been in force for a day, removes the content of requests that are past it.
 * Stored files are deleted only after the database says they are gone, so a
 * failure leaves a file without a record, never a record without its file.
 */
export async function applyRetention(pool: Pool, store: ObjectStore): Promise<Swept> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  const total: Swept = { requests: 0, files: 0, customers: 0 };
  for (const { id: workspaceId } of workspaces.rows) {
    // Batches, each its own transaction, until this workspace has nothing due. Bounded, so one
    // workspace with a large backlog cannot hold the others up for ever: it carries on next time.
    for (let batch = 0; batch < 25; batch += 1) {
      const swept = await withWorkspace(pool, workspaceId, async (tx) => {
        const policy = await tx.query<{ months: number }>(
          `SELECT retention_months AS months FROM workspaces
            WHERE retention_months IS NOT NULL AND retention_updated_at <= now() - make_interval(hours => $1)`,
          [RETENTION_GRACE_HOURS],
        );
        return policy.rows[0] ? sweep(tx, workspaceId, policy.rows[0].months) : null;
      });
      if (!swept || swept.requests === 0) break;
      for (const key of swept.keys) await store.delete(key).catch((error: unknown) => console.error("retention: could not delete a stored file", key, error));
      total.requests += swept.requests;
      total.files += swept.files;
      total.customers += swept.customers;
      if (swept.requests < BATCH) break;
    }
  }
  return total;
}
