import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";
import { withWorkspace, type BuildWorkspaceExportPayload, type ObjectStore, type Pool, type Tx } from "@logaxp/db";

// Builds one archive of everything a workspace holds, so a company can take
// its data with it. Every query runs as the application role, scoped to that
// workspace, so the archive cannot contain anyone else's rows.
//
// What is deliberately left out: API keys, signing and webhook secrets,
// passwords and sessions. They are not the workspace's data; they are how the
// platform recognises it.

export const EXPORT_DAYS = 7;
/** Files are included up to this total. Past it they are listed, with a note, but not copied in. */
const MAX_ATTACHMENT_BYTES = 200 * 1024 * 1024;

const README = `This archive holds your workspace's data.

data/workspace.json         the workspace and its branding
data/staff.json             the people on your team
data/queues.json            team queues, who works them, and the topics that route to them
data/applications.json      connected applications, their environments and verified context fields
data/fields.json            your custom fields
data/saved_replies.json     saved replies
data/customers.json         your customers and the IDs your applications know them by
data/requests.json          every request, with its custom fields and verified context
data/messages.json          every message, including internal notes (visibility: "internal")
data/events.json            what happened to each request, and when
data/attachments.json       every file, and where it is in this archive
attachments/                the files themselves

Times are in UTC. A customer whose data was erased appears with no name or email, and their messages have no text.
API keys, signing secrets, webhook secrets and passwords are not included.
Confidential employee cases are not included either: they are for the staff named on their service and nobody else.
`;

const rows = async (tx: Tx, sql: string) => (await tx.query(sql)).rows as Record<string, unknown>[];

/** A filename that is safe inside an archive on any system. */
const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, "_").slice(0, 120) || "file";

async function gather(tx: Tx, store: ObjectStore) {
  const data: Record<string, Record<string, unknown>[]> = {
    workspace: await rows(tx, "SELECT id, slug::text AS slug, name, ticket_prefix, brand_color, brand_greeting, created_at FROM workspaces"),
    staff: await rows(
      tx,
      `SELECT m.id, m.display_name, e.email, m.role, m.created_at, m.deactivated_at
         FROM staff_memberships m JOIN workspace_staff_emails() e ON e.membership_id = m.id
        ORDER BY m.created_at`,
    ),
    queues: await rows(
      tx,
      `SELECT t.id, t.name, t.description, t.is_fallback AS catches_everything_else, t.created_at,
              COALESCE((SELECT array_agg(tm.membership_id::text) FROM team_memberships tm WHERE tm.team_id = t.id), '{}') AS member_ids,
              COALESCE((SELECT array_agg(DISTINCT r.category) FROM routing_rules r WHERE r.team_id = t.id AND r.category IS NOT NULL), '{}') AS topics
         FROM teams t ORDER BY t.created_at`,
    ),
    applications: await rows(
      tx,
      `SELECT a.id, a.name, a.slug::text AS slug, a.created_at,
              (SELECT COALESCE(json_agg(json_build_object('id', e.id, 'name', e.name) ORDER BY e.name), '[]')
                 FROM environments e WHERE e.application_id = a.id) AS environments,
              (SELECT COALESCE(json_agg(json_build_object('key', f.key, 'label', f.label, 'type', f.value_type) ORDER BY f.position), '[]')
                 FROM context_field_definitions f WHERE f.application_id = a.id) AS verified_context_fields
         FROM applications a ORDER BY a.created_at`,
    ),
    fields: await rows(
      tx,
      "SELECT id, key, label, field_type AS type, options, created_at, archived_at FROM ticket_field_definitions ORDER BY position, created_at",
    ),
    saved_replies: await rows(tx, "SELECT id, title, body, created_at FROM saved_replies ORDER BY title"),
    customers: await rows(
      tx,
      `SELECT c.id, c.display_name AS name, c.email::text AS email, c.created_at, c.erased_at,
              (SELECT COALESCE(json_agg(json_build_object('application_id', i.application_id, 'external_user_id', i.external_user_id)), '[]')
                 FROM contact_identities i WHERE i.contact_id = c.id) AS identities
         FROM contacts c ORDER BY c.created_at`,
    ),
    requests: await rows(
      tx,
      `SELECT t.id, t.reference, t.desk, t.subject, t.status, t.waiting_on, t.category, t.contact_id AS customer_id,
              t.service_id, t.form_values AS answers,
              t.application_id, t.environment_id, t.assignee_id, t.team_id AS queue_id, t.custom_fields AS fields,
              t.first_response_at, t.resolved_at, t.resolution_reason, t.created_at, t.updated_at,
              (SELECT json_build_object('source', s.source, 'captured_at', s.captured_at, 'fields', s.fields)
                 FROM ticket_context_snapshots s WHERE s.ticket_id = t.id) AS verified_context
         FROM tickets t WHERE NOT t.confidential ORDER BY t.created_at`,
    ),
    messages: await rows(
      tx,
      `SELECT m.id, m.ticket_id AS request_id, m.author_type, m.author_contact_id AS customer_id,
              m.author_membership_id AS staff_id, m.channel, m.visibility, m.body,
              (m.redacted_at IS NOT NULL) AS redacted, m.created_at
         FROM messages m WHERE m.ticket_id NOT IN (SELECT id FROM tickets WHERE confidential) ORDER BY m.seq`,
    ),
    events: await rows(tx, "SELECT ticket_id AS request_id, type, actor_type, actor_id, data, created_at FROM ticket_events WHERE ticket_id NOT IN (SELECT id FROM tickets WHERE confidential) ORDER BY id"),
  };

  // Only files that passed their check, and only ones attached to a message.
  const attachments = (await tx.query<{
    id: string;
    request_id: string;
    message_id: string;
    filename: string;
    content_type: string;
    size_bytes: number;
    storage_key: string;
    created_at: Date;
  }>(
    `SELECT id, ticket_id AS request_id, message_id, filename, content_type, size_bytes, storage_key, created_at
       FROM attachments
      WHERE scan_status = 'clean' AND message_id IS NOT NULL
        AND ticket_id NOT IN (SELECT id FROM tickets WHERE confidential)
      ORDER BY created_at`,
  )).rows;

  const files: Zippable = {};
  let copied = 0;
  data.attachments = [];
  for (const { storage_key: key, ...file } of attachments) {
    const path = `attachments/${file.id}-${safeName(file.filename)}`;
    let included = false;
    if (copied + file.size_bytes <= MAX_ATTACHMENT_BYTES) {
      try {
        files[path] = new Uint8Array(await store.get(key));
        copied += file.size_bytes;
        included = true;
      } catch {
        // The file is gone from storage: the list says so instead of failing the whole export.
      }
    }
    data.attachments.push({ ...file, path: included ? path : null, included });
  }
  return { data, files };
}

/** Builds the archive and stores it. A failure is recorded on the export, with the reason, and not retried. */
export async function buildWorkspaceExport(pool: Pool, store: ObjectStore, payload: BuildWorkspaceExportPayload): Promise<"ready" | "failed" | "skipped"> {
  const pending = await withWorkspace(pool, payload.workspaceId, (tx) =>
    tx.query("SELECT 1 FROM workspace_exports WHERE id = $1 AND status = 'pending'", [payload.exportId]),
  );
  if (pending.rowCount === 0) return "skipped";

  try {
    const { data, files } = await withWorkspace(pool, payload.workspaceId, (tx) => gather(tx, store));
    const archive: Zippable = { "README.txt": strToU8(README), ...files };
    const counts: Record<string, number> = {};
    for (const [name, list] of Object.entries(data)) {
      archive[`data/${name}.json`] = strToU8(JSON.stringify(list, null, 2));
      if (name !== "workspace") counts[name] = list.length;
    }
    const zip = Buffer.from(zipSync(archive, { level: 6 }));
    const key = `${payload.workspaceId}/${payload.exportId}`;
    await store.put(key, zip);
    await withWorkspace(pool, payload.workspaceId, (tx) =>
      tx.query(
        `UPDATE workspace_exports
            SET status = 'ready', completed_at = now(), expires_at = now() + make_interval(days => $2),
                storage_key = $3, size_bytes = $4, counts = $5
          WHERE id = $1`,
        [payload.exportId, EXPORT_DAYS, key, zip.length, JSON.stringify(counts)],
      ),
    );
    return "ready";
  } catch (error) {
    await withWorkspace(pool, payload.workspaceId, (tx) =>
      tx.query("UPDATE workspace_exports SET status = 'failed', completed_at = now(), error = $2 WHERE id = $1", [
        payload.exportId,
        (error instanceof Error ? error.message : "The export could not be built.").slice(0, 300),
      ]),
    );
    return "failed";
  }
}

/** Deletes export files whose week is up. The row stays, as a record that the export was made. */
export async function purgeExpiredExports(pool: Pool, store: ObjectStore): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let purged = 0;
  for (const { id } of workspaces.rows) {
    const expired = await withWorkspace(pool, id, async (tx) => {
      const due = await tx.query<{ id: string; storage_key: string | null }>(
        "SELECT id, storage_key FROM workspace_exports WHERE status = 'ready' AND expires_at <= now() FOR UPDATE",
      );
      await tx.query("UPDATE workspace_exports SET status = 'expired', storage_key = NULL WHERE id = ANY($1::uuid[])", [
        due.rows.map((row) => row.id),
      ]);
      return due.rows;
    });
    for (const row of expired) {
      if (row.storage_key) await store.delete(row.storage_key);
      purged++;
    }
  }
  return purged;
}

/** Opens an archive: every text file in it, by path. For the tests, and for anyone checking an export by hand. */
export function readExportArchive(zip: Buffer): Record<string, string> {
  return Object.fromEntries(Object.entries(unzipSync(new Uint8Array(zip))).map(([path, bytes]) => [path, strFromU8(bytes)]));
}
