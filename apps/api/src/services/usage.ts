import { enqueueJob, JOBS, type BuildWorkspaceExportPayload, type ObjectStore, type Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";

// Usage and export: what a workspace has used this month, and a way to take
// everything it holds away with it.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

const one = async <T extends Record<string, unknown>>(tx: Tx, sql: string): Promise<T> => (await tx.query<T>(sql)).rows[0]!;

// --- Usage ---------------------------------------------------------------------

/**
 * This calendar month (UTC) so far, counted from the workspace's own records.
 * Nothing here is estimated: each number is a count of rows that exist.
 */
export async function usageOverview(tx: Tx) {
  const month = "date_trunc('month', now())";

  const period = await one<{ starts_at: Date; ends_at: Date }>(tx, `SELECT ${month} AS starts_at, ${month} + interval '1 month' AS ends_at`);
  const seats = await one<{ active: number; admins: number; invited: number }>(
    tx,
    `SELECT (SELECT count(*)::int FROM staff_memberships WHERE deactivated_at IS NULL) AS active,
            (SELECT count(*)::int FROM staff_memberships WHERE deactivated_at IS NULL AND role = 'admin') AS admins,
            (SELECT count(*)::int FROM invitations WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) AS invited`,
  );
  const requests = await one<{ this_month: number; last_month: number; open_now: number }>(
    tx,
    `SELECT count(*) FILTER (WHERE created_at >= ${month})::int AS this_month,
            count(*) FILTER (WHERE created_at >= ${month} - interval '1 month' AND created_at < ${month})::int AS last_month,
            count(*) FILTER (WHERE status = 'open')::int AS open_now
       FROM tickets`,
  );
  const history = await tx.query<{ month: string; requests: number }>(
    `SELECT to_char(m, 'YYYY-MM') AS month, count(t.id)::int AS requests
       FROM generate_series(${month} - interval '5 months', ${month}, interval '1 month') m
       LEFT JOIN tickets t ON t.created_at >= m AND t.created_at < m + interval '1 month'
      GROUP BY m ORDER BY m`,
  );
  const messages = await one<{ from_customers: number; replies: number; notes: number }>(
    tx,
    `SELECT count(*) FILTER (WHERE author_type = 'contact')::int AS from_customers,
            count(*) FILTER (WHERE author_type = 'staff' AND visibility = 'public')::int AS replies,
            count(*) FILTER (WHERE author_type = 'staff' AND visibility = 'internal')::int AS notes
       FROM messages WHERE created_at >= ${month}`,
  );
  const channels = await tx.query<{ channel: string; messages: number }>(
    `SELECT channel, count(*)::int AS messages
       FROM messages WHERE author_type = 'contact' AND created_at >= ${month}
      GROUP BY channel ORDER BY count(*) DESC, channel`,
  );
  const customers = await one<{ total: number; new_this_month: number }>(
    tx,
    `SELECT count(*) FILTER (WHERE erased_at IS NULL)::int AS total,
            count(*) FILTER (WHERE erased_at IS NULL AND created_at >= ${month})::int AS new_this_month
       FROM contacts WHERE merged_into_id IS NULL`,
  );
  const emails = await one<{ sent: number; failed: number }>(
    tx,
    `SELECT count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM notifications WHERE created_at >= ${month}`,
  );
  const ai = await one<{ calls: number; input_tokens: number; output_tokens: number }>(
    tx,
    `SELECT count(*)::int AS calls, COALESCE(sum(input_tokens), 0)::int AS input_tokens, COALESCE(sum(output_tokens), 0)::int AS output_tokens
       FROM ai_usage WHERE created_at >= ${month}`,
  );
  const storage = await one<{ files: number; bytes: string }>(
    tx,
    "SELECT count(*)::int AS files, COALESCE(sum(size_bytes), 0)::bigint AS bytes FROM attachments WHERE scan_status <> 'quarantined'",
  );
  const webhooks = await one<{ delivered: number; failed: number }>(
    tx,
    `SELECT count(*) FILTER (WHERE status = 'delivered')::int AS delivered, count(*) FILTER (WHERE status = 'failed')::int AS failed
       FROM webhook_deliveries WHERE created_at >= ${month}`,
  );

  return {
    period,
    seats: { ...seats, agents: seats.active - seats.admins },
    requests: { ...requests, history: history.rows },
    messages: { ...messages, by_channel: channels.rows },
    customers,
    emails,
    ai,
    storage: { files: storage.files, bytes: Number(storage.bytes) },
    webhooks,
  };
}

// --- Export ----------------------------------------------------------------------

export async function listExports(tx: Tx) {
  const { rows } = await tx.query<{
    id: string;
    status: string;
    requested_by: string;
    created_at: Date;
    completed_at: Date | null;
    expires_at: Date | null;
    size_bytes: string | null;
    counts: Record<string, number>;
    error: string | null;
  }>(
    `SELECT e.id, e.status, m.display_name AS requested_by, e.created_at, e.completed_at, e.expires_at, e.size_bytes, e.counts, e.error
       FROM workspace_exports e
       JOIN staff_memberships m ON m.workspace_id = e.workspace_id AND m.id = e.requested_by_membership_id
      ORDER BY e.created_at DESC
      LIMIT 10`,
  );
  return rows.map((row) => ({ ...row, size_bytes: row.size_bytes === null ? null : Number(row.size_bytes) }));
}

/** Starts an export. One at a time: a second request while one is being built is refused. */
export async function requestExport(tx: Tx, actor: Actor): Promise<{ id: string }> {
  const running = await tx.query("SELECT 1 FROM workspace_exports WHERE status = 'pending' AND created_at > now() - interval '1 hour'");
  if (running.rowCount) {
    throw new DomainError(409, "export_in_progress", "An export is already being prepared. It will appear here when it is ready.");
  }
  const { rows } = await tx.query<{ id: string }>(
    "INSERT INTO workspace_exports (workspace_id, requested_by_membership_id) VALUES ($1, $2) RETURNING id",
    [actor.workspaceId, actor.membershipId],
  );
  const id = rows[0]!.id;
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1, 'staff', $2, 'export.requested', 'workspace_export', $3)`,
    [actor.workspaceId, actor.membershipId, id],
  );
  await enqueueJob(tx, JOBS.buildWorkspaceExport, { workspaceId: actor.workspaceId, exportId: id } satisfies BuildWorkspaceExportPayload);
  return { id };
}

/** The archive's bytes, for a ready export that has not expired. Each download is recorded. */
export async function downloadExport(tx: Tx, store: ObjectStore, actor: Actor, exportId: string) {
  const found = await tx.query<{ storage_key: string; created_at: Date; slug: string }>(
    `SELECT e.storage_key, e.created_at, w.slug::text AS slug
       FROM workspace_exports e JOIN workspaces w ON w.id = e.workspace_id
      WHERE e.id = $1 AND e.status = 'ready' AND e.expires_at > now() AND e.storage_key IS NOT NULL`,
    [exportId],
  );
  const row = found.rows[0];
  if (!row) throw notFound("Export");
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1, 'staff', $2, 'export.downloaded', 'workspace_export', $3)`,
    [actor.workspaceId, actor.membershipId, exportId],
  );
  return {
    data: await store.get(row.storage_key),
    filename: `${row.slug}-export-${row.created_at.toISOString().slice(0, 10)}.zip`,
  };
}
