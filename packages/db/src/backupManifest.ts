import pg from "pg";

// What a backup must contain, measured the same way before the dump and after
// a restore. If the two agree, the restore brought back what was there.
//
// The measure is taken from the database's own catalogue, not from a list
// kept here: a table added by a later migration is counted the day it exists.
// (An earlier version listed thirteen tables by name, and would have passed a
// restore that lost everything added since.)

/** One workspace as a backup saw it. A recovery is judged workspace by workspace. */
export interface WorkspaceMeasure {
  id: string;
  slug: string;
  /** Rows this workspace owns in each table that is kept per workspace. */
  rows: Record<string, number>;
  /** A checksum over the text of every message in this workspace's requests. */
  content: string;
}

export interface BackupManifest {
  /** 2 since tables and workspaces were measured from the catalogue. A manifest without it is the older kind. */
  version?: 2;
  taken_at: string;
  /** Row counts for the tables that hold what customers and agents wrote. Kept for older manifests. */
  counts: Record<string, number>;
  /** One checksum over every message's text, and one over every ticket. */
  checksums: { messages: string; tickets: string };
  /** Every attachment that should have a file, with the hash its bytes must have. */
  attachments: { storage_key: string; sha256: string; size_bytes: number }[];
  /** Row counts for every table in the application's schema. */
  tables?: Record<string, number>;
  workspaces?: WorkspaceMeasure[];
  /** How isolation is enforced: tables with forced row-level security, and their policies. */
  protection?: { forced_tables: number; policies: number };
  /** The newest migration applied, so a restore is known to be at the same schema. */
  schema?: { migrations: number; latest: string | null };
  /** Files the backup could not fetch or whose bytes did not match. Empty for a complete backup. */
  missing_files?: string[];
}

type Measured = Omit<BackupManifest, "taken_at" | "missing_files">;
type Client = pg.Client | pg.PoolClient;

/** A name from the catalogue, quoted for use in a query. */
const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Measures a database. The connection must be able to read every workspace's
 * rows (the role that takes backups bypasses row-level security).
 */
export async function measure(client: Client): Promise<Measured> {
  const listed = await client.query<{ name: string; per_workspace: boolean }>(
    `SELECT c.relname AS name,
            EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'workspace_id' AND NOT a.attisdropped) AS per_workspace
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r'
      ORDER BY c.relname`,
  );

  const tables: Record<string, number> = {};
  const byWorkspace = new Map<string, Record<string, number>>();
  for (const table of listed.rows) {
    const total = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${quoted(table.name)}`);
    tables[table.name] = total.rows[0]!.n;
    if (!table.per_workspace) continue;
    const split = await client.query<{ workspace_id: string | null; n: number }>(
      `SELECT workspace_id::text AS workspace_id, count(*)::int AS n FROM ${quoted(table.name)} GROUP BY 1`,
    );
    for (const row of split.rows) {
      if (!row.workspace_id) continue;
      const rows = byWorkspace.get(row.workspace_id) ?? {};
      rows[table.name] = row.n;
      byWorkspace.set(row.workspace_id, rows);
    }
  }

  const content = await client.query<{ workspace_id: string; sum: string }>(
    `SELECT workspace_id::text AS workspace_id, md5(string_agg(id::text || ':' || coalesce(md5(body), '-'), ',' ORDER BY id)) AS sum
       FROM messages GROUP BY 1`,
  );
  const contentOf = new Map(content.rows.map((row) => [row.workspace_id, row.sum]));
  const workspaces = await client.query<{ id: string; slug: string }>("SELECT id::text AS id, slug::text AS slug FROM workspaces ORDER BY id");

  const messages = await client.query<{ sum: string | null }>(
    "SELECT md5(string_agg(id::text || ':' || coalesce(md5(body), '-'), ',' ORDER BY id)) AS sum FROM messages",
  );
  const tickets = await client.query<{ sum: string | null }>(
    "SELECT md5(string_agg(id::text || ':' || reference || ':' || status || ':' || md5(subject), ',' ORDER BY id)) AS sum FROM tickets",
  );
  const attachments = await client.query<{ storage_key: string; sha256: string; size_bytes: number }>(
    "SELECT storage_key, sha256, size_bytes FROM attachments WHERE scan_status <> 'quarantined' ORDER BY storage_key",
  );
  const protection = await client.query<{ forced_tables: number; policies: number }>(
    `SELECT (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity) AS forced_tables,
            (SELECT count(*)::int FROM pg_policies WHERE schemaname = 'public') AS policies`,
  );
  const schema = await client.query<{ migrations: number; latest: string | null }>("SELECT count(*)::int AS migrations, max(name) AS latest FROM schema_migrations");

  return {
    version: 2,
    counts: tables,
    checksums: { messages: messages.rows[0]!.sum ?? "", tickets: tickets.rows[0]!.sum ?? "" },
    attachments: attachments.rows,
    tables,
    workspaces: workspaces.rows.map((workspace) => ({
      id: workspace.id,
      slug: workspace.slug,
      rows: byWorkspace.get(workspace.id) ?? {},
      content: contentOf.get(workspace.id) ?? "",
    })),
    protection: protection.rows[0]!,
    schema: schema.rows[0]!,
  };
}

/** The differences between what was backed up and what was restored. Empty means identical. */
export function compare(expected: BackupManifest, actual: Measured): string[] {
  const problems: string[] = [];
  // An older manifest names only the tables it counted; a newer one names every table.
  const wanted = expected.tables ?? expected.counts;
  const found = actual.tables ?? actual.counts;
  for (const [table, count] of Object.entries(wanted)) {
    if (found[table] === undefined) problems.push(`${table}: the table is missing after restore`);
    else if (found[table] !== count) problems.push(`${table}: backed up ${count} rows, restored ${found[table]}`);
  }
  if (actual.checksums.messages !== expected.checksums.messages) problems.push("message text differs after restore");
  if (actual.checksums.tickets !== expected.checksums.tickets) problems.push("tickets differ after restore");
  if (actual.attachments.length !== expected.attachments.length) {
    problems.push(`attachment records: backed up ${expected.attachments.length}, restored ${actual.attachments.length}`);
  }

  // Workspace by workspace: a restore that brought back the totals but mixed or lost one company's rows fails here.
  const restored = new Map((actual.workspaces ?? []).map((workspace) => [workspace.id, workspace]));
  for (const workspace of expected.workspaces ?? []) {
    const back = restored.get(workspace.id);
    if (!back) {
      problems.push(`workspace ${workspace.slug}: missing after restore`);
      continue;
    }
    for (const [table, count] of Object.entries(workspace.rows)) {
      if ((back.rows[table] ?? 0) !== count) problems.push(`workspace ${workspace.slug}: ${table} had ${count} rows, restored ${back.rows[table] ?? 0}`);
    }
    for (const table of Object.keys(back.rows)) {
      if (workspace.rows[table] === undefined) problems.push(`workspace ${workspace.slug}: ${table} has ${back.rows[table]} rows it did not have`);
    }
    if (back.content !== workspace.content) problems.push(`workspace ${workspace.slug}: message text differs after restore`);
  }

  if (expected.protection && actual.protection) {
    if (actual.protection.forced_tables < expected.protection.forced_tables) {
      problems.push(`isolation: ${expected.protection.forced_tables} tables had forced row-level security, ${actual.protection.forced_tables} do after restore`);
    }
    if (actual.protection.policies < expected.protection.policies) {
      problems.push(`isolation: ${expected.protection.policies} policies were in force, ${actual.protection.policies} are after restore`);
    }
  }
  if (expected.schema && actual.schema && (expected.schema.latest !== actual.schema.latest || expected.schema.migrations !== actual.schema.migrations)) {
    problems.push(`schema: backed up at ${expected.schema.latest} (${expected.schema.migrations} migrations), restored at ${actual.schema.latest} (${actual.schema.migrations})`);
  }
  return problems;
}
