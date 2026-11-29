import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { RETENTION_GRACE_HOURS, retentionPreview, withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";

// How long a workspace keeps what people wrote. Administrators only. The
// removal itself is done by the worker (packages/db/src/retention.ts).

const months = z.number().int().min(1).max(120);
const settingsBody = z.object({ months: months.nullable() });
const previewQuery = z.object({ months: z.coerce.number().int().min(1).max(120) });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

async function settings(tx: Tx) {
  const { rows } = await tx.query<{ months: number | null; updated_at: Date | null; takes_effect_at: Date | null; removed: number }>(
    `SELECT retention_months AS months, retention_updated_at AS updated_at,
            CASE WHEN retention_months IS NOT NULL THEN retention_updated_at + make_interval(hours => $1) END AS takes_effect_at,
            (SELECT count(*)::int FROM tickets WHERE purged_at IS NOT NULL) AS removed
       FROM workspaces`,
    [RETENTION_GRACE_HOURS],
  );
  const row = rows[0]!;
  return {
    ...row,
    // What the period in force would remove at the next sweep.
    due: row.months === null ? null : await retentionPreview(tx, row.months),
  };
}

export function registerRetentionApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  // The policy is the whole workspace's, whichever desk the administrator is working in.
  const whole = { unscoped: true };

  app.get("/v1/admin/retention", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, settings, whole));

  /** What a period would remove if it applied now. Changes nothing. */
  app.get("/v1/admin/retention/preview", adminOnly, async (request) => {
    const query = previewQuery.parse(request.query);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => retentionPreview(tx, query.months), whole);
  });

  app.put("/v1/admin/retention", adminOnly, async (request) => {
    const body = settingsBody.parse(request.body);
    const staff = request.staff!;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const before = await tx.query<{ months: number | null }>("SELECT retention_months AS months FROM workspaces FOR UPDATE");
        if (before.rows[0]!.months !== body.months) {
          await tx.query("UPDATE workspaces SET retention_months = $1, retention_updated_at = now()", [body.months]);
          await tx.query(
            `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
             VALUES ($1, 'staff', $2, 'retention.updated', 'workspace', $1, $3)`,
            [staff.workspaceId, staff.membershipId, JSON.stringify({ from_months: before.rows[0]!.months ?? "keep", to_months: body.months ?? "keep" })],
          );
        }
        return settings(tx);
      },
      whole,
    );
  });
}
