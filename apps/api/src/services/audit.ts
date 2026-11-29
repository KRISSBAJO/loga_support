import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";

// Reading and exporting the audit log: who did what to the workspace's
// settings, people, credentials and data, and when. The log itself is written
// by the services that make each change. Nothing here can alter it: the
// application's database role may only add to it.

export interface AuditFilter {
  /** Whole days, in the workspace's own time zone. */
  from?: string | undefined;
  to?: string | undefined;
  /** An action ("member.role_changed") or the part before its dot ("member"). */
  action?: string | undefined;
  /** A staff member, by membership id. */
  actor?: string | undefined;
}

interface Entry {
  id: string;
  created_at: Date;
  actor_type: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  data: Record<string, unknown>;
}

const PAGE = 100;
/** A year of a busy workspace. Past this, export a shorter period. */
export const EXPORT_LIMIT = 100_000;

function where(filter: AuditFilter): { sql: string; values: unknown[] } {
  const values: unknown[] = [filter.from ?? null, filter.to ?? null, filter.action ?? null, filter.actor ?? null];
  const sql = `($1::date IS NULL OR a.created_at >= ($1::date)::timestamp AT TIME ZONE w.timezone)
    AND ($2::date IS NULL OR a.created_at < ($2::date + 1)::timestamp AT TIME ZONE w.timezone)
    AND ($3::text IS NULL OR a.action = $3 OR a.action LIKE replace(replace($3, '%', ''), '_', '\\_') || '.%')
    AND ($4::uuid IS NULL OR (a.actor_type = 'staff' AND a.actor_id = $4))`;
  return { sql, values };
}

const SELECT = `SELECT a.id::text AS id, a.created_at, a.actor_type, a.actor_id, m.display_name AS actor_name,
         a.action, a.target_type, a.target_id, a.data
    FROM audit_log a
    JOIN workspaces w ON w.id = a.workspace_id
    LEFT JOIN staff_memberships m ON a.actor_type = 'staff' AND m.id = a.actor_id`;

function checkRange(filter: AuditFilter): void {
  if (filter.from && filter.to && filter.from > filter.to) {
    throw new DomainError(422, "invalid_range", "The end date must not be before the start date.");
  }
}

/** One page of the log, newest first. `before` is the id of the last entry of the page above. */
export async function listAudit(tx: Tx, filter: AuditFilter, before?: string) {
  checkRange(filter);
  const { sql, values } = where(filter);
  const { rows } = await tx.query<Entry>(`${SELECT} WHERE ${sql} AND ($5::bigint IS NULL OR a.id < $5) ORDER BY a.id DESC LIMIT ${PAGE + 1}`, [...values, before ?? null]);
  const entries = rows.slice(0, PAGE);
  return { entries, next: rows.length > PAGE ? entries[entries.length - 1]!.id : null };
}

/** What the log can be narrowed by: the kinds of action it holds and the people who appear in it. */
export async function auditFacets(tx: Tx) {
  const kinds = await tx.query<{ kind: string }>("SELECT DISTINCT split_part(action, '.', 1) AS kind FROM audit_log ORDER BY 1");
  const people = await tx.query<{ id: string; name: string }>(
    `SELECT m.id, m.display_name AS name FROM staff_memberships m
      WHERE EXISTS (SELECT 1 FROM audit_log a WHERE a.actor_type = 'staff' AND a.actor_id = m.id)
      ORDER BY lower(m.display_name)`,
  );
  const zone = await tx.query<{ timezone: string }>("SELECT timezone FROM workspaces");
  return { kinds: kinds.rows.map((row) => row.kind), people: people.rows, timezone: zone.rows[0]!.timezone };
}

/** A spreadsheet opens a cell beginning with one of these as a formula. A leading apostrophe makes it text. */
const cell = (value: string) => {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * The log as CSV, oldest first, for an auditor or a spreadsheet. Times are
 * UTC. Taking a copy is itself recorded.
 */
export async function exportAudit(tx: Tx, actor: { workspaceId: string; membershipId: string }, filter: AuditFilter): Promise<{ csv: string; rows: number }> {
  checkRange(filter);
  const { sql, values } = where(filter);
  const { rows } = await tx.query<Entry>(`${SELECT} WHERE ${sql} ORDER BY a.id LIMIT ${EXPORT_LIMIT + 1}`, values);
  if (rows.length > EXPORT_LIMIT) {
    throw new DomainError(422, "too_many_entries", `That is more than ${EXPORT_LIMIT.toLocaleString("en")} entries. Choose a shorter period.`);
  }
  const lines = ["entry,time_utc,actor_type,actor,actor_id,action,target_type,target_id,details"];
  for (const row of rows) {
    lines.push(
      [
        row.id,
        row.created_at.toISOString(),
        row.actor_type,
        row.actor_name ?? "",
        row.actor_id ?? "",
        row.action,
        row.target_type ?? "",
        row.target_id ?? "",
        Object.keys(row.data).length > 0 ? JSON.stringify(row.data) : "",
      ]
        .map(cell)
        .join(","),
    );
  }
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, 'audit.exported', 'workspace', $1, $3)`,
    [actor.workspaceId, actor.membershipId, JSON.stringify({ entries: rows.length, ...filter })],
  );
  return { csv: `${lines.join("\r\n")}\r\n`, rows: rows.length };
}
