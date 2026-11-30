import { withWorkspace, type Pool } from "./index.ts";
import type { ObjectStore } from "./objectStore.ts";

// Reminders that have come due. The worker runs this every minute.

/**
 * Puts each due reminder into its owner's Activity, once. A reminder is one
 * person's own: nothing about the request, alert or thread it is on changes.
 * Returns how many were brought back.
 */
export async function fireDueReminders(pool: Pool): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspaces_with_due_reminders() AS id");
  let fired = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    fired += await withWorkspace(pool, workspaceId, async (tx) => {
      const due = await tx.query<{ id: string; membership_id: string; ticket_id: string | null; post_id: string | null; alert_id: string | null; incident_id: string | null; channel_id: string | null; note: string | null }>(
        `UPDATE reminders r SET fired_at = now()
          WHERE r.fired_at IS NULL AND r.done_at IS NULL AND r.due_at <= now()
        RETURNING r.id::text AS id, r.membership_id, r.ticket_id, r.post_id::text AS post_id, r.alert_id, r.incident_id, r.note,
                  (SELECT p.channel_id FROM channel_posts p WHERE p.id = r.post_id) AS channel_id`,
      );
      for (const reminder of due.rows) {
        await tx.query(
          `INSERT INTO activity_items (workspace_id, membership_id, kind, group_key, ticket_id, channel_id, post_id, alert_id, incident_id, note)
           VALUES ($1, $2, 'reminder', $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (membership_id, group_key) WHERE read_at IS NULL DO UPDATE SET updated_at = now(), note = EXCLUDED.note`,
          [workspaceId, reminder.membership_id, `reminder:${reminder.id}`, reminder.ticket_id, reminder.channel_id, reminder.post_id, reminder.alert_id, reminder.incident_id, reminder.note],
        );
      }
      return due.rowCount ?? 0;
    });
  }
  return fired;
}

/**
 * Removes the workspaces an operator asked to have deleted, once their week's
 * wait is over and only if they are still suspended. The rows go in one
 * transaction; the stored files go after, so a failure part-way leaves a file
 * without a record and never a record without its file. Returns the ids removed.
 */
export async function purgeDueWorkspaces(pool: Pool, store: ObjectStore): Promise<string[]> {
  const due = await pool.query<{ id: string }>("SELECT id FROM ops_deletions() WHERE due");
  const removed: string[] = [];
  for (const { id } of due.rows) {
    const keys = await withWorkspace(pool, id, async (tx) => {
      const files = await tx.query<{ key: string }>(
        `SELECT storage_key AS key FROM attachments
          UNION ALL SELECT storage_key FROM workspace_exports WHERE storage_key IS NOT NULL
          UNION ALL SELECT brand_logo_key FROM workspaces WHERE brand_logo_key IS NOT NULL`,
      );
      return files.rows.map((row) => row.key);
    });
    const gone = await pool.query<{ n: number }>("SELECT ops_purge_workspace($1) AS n", [id]);
    if ((gone.rows[0]?.n ?? -1) < 0) continue;
    for (const key of keys) await store.delete(key).catch((error: unknown) => console.error(`could not delete the stored file ${key}:`, error));
    removed.push(id);
  }
  return removed;
}
