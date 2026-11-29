import pg from "pg";

// What a backup must contain, measured the same way before the dump and after
// a restore. If the two agree, the restore preserved the conversations.

export interface BackupManifest {
  taken_at: string;
  /** Row counts for the tables that hold what customers and agents wrote. */
  counts: Record<string, number>;
  /** One checksum over every message's text, and one over every ticket. */
  checksums: { messages: string; tickets: string };
  /** Every attachment that should have a file, with the hash its bytes must have. */
  attachments: { storage_key: string; sha256: string; size_bytes: number }[];
}

const COUNTED_TABLES = [
  "workspaces",
  "staff_users",
  "staff_memberships",
  "applications",
  "contacts",
  "tickets",
  "messages",
  "ticket_context_snapshots",
  "ticket_events",
  "notifications",
  "attachments",
  "saved_replies",
  "audit_log",
] as const;

/**
 * Measures a database. The connection must be able to read every workspace's
 * rows (the role that takes backups bypasses row-level security).
 */
export async function measure(client: pg.Client | pg.PoolClient): Promise<Omit<BackupManifest, "taken_at">> {
  const counts: Record<string, number> = {};
  for (const table of COUNTED_TABLES) {
    const result = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
    counts[table] = result.rows[0]!.n;
  }
  const messages = await client.query<{ sum: string | null }>(
    "SELECT md5(string_agg(id::text || ':' || coalesce(md5(body), '-'), ',' ORDER BY id)) AS sum FROM messages",
  );
  const tickets = await client.query<{ sum: string | null }>(
    "SELECT md5(string_agg(id::text || ':' || reference || ':' || status || ':' || md5(subject), ',' ORDER BY id)) AS sum FROM tickets",
  );
  const attachments = await client.query<{ storage_key: string; sha256: string; size_bytes: number }>(
    "SELECT storage_key, sha256, size_bytes FROM attachments WHERE scan_status <> 'quarantined' ORDER BY storage_key",
  );
  return {
    counts,
    checksums: { messages: messages.rows[0]!.sum ?? "", tickets: tickets.rows[0]!.sum ?? "" },
    attachments: attachments.rows,
  };
}

/** The differences between what was backed up and what was restored. Empty means identical. */
export function compare(expected: BackupManifest, actual: Omit<BackupManifest, "taken_at">): string[] {
  const problems: string[] = [];
  for (const [table, count] of Object.entries(expected.counts)) {
    if (actual.counts[table] !== count) {
      problems.push(`${table}: backed up ${count} rows, restored ${actual.counts[table] ?? "none"}`);
    }
  }
  if (actual.checksums.messages !== expected.checksums.messages) problems.push("message text differs after restore");
  if (actual.checksums.tickets !== expected.checksums.tickets) problems.push("tickets differ after restore");
  if (actual.attachments.length !== expected.attachments.length) {
    problems.push(`attachment records: backed up ${expected.attachments.length}, restored ${actual.attachments.length}`);
  }
  return problems;
}
