import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { auditFacets, exportAudit, listAudit } from "../services/audit.ts";

// The workspace's audit log, for its administrators: read it, narrow it, take a copy.

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date such as 2026-11-30.")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)), "That is not a real date.");
const filterQuery = z.object({
  from: date.optional(),
  to: date.optional(),
  action: z.string().regex(/^[a-z_]+(\.[a-z_]+)?$/).optional(),
  actor: z.uuid().optional(),
});
const listQuery = filterQuery.extend({ before: z.string().regex(/^\d{1,18}$/).optional() });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export function registerAuditApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };

  app.get("/v1/admin/audit", adminOnly, async (request) => {
    const { before, ...filter } = listQuery.parse(request.query);
    // The log is the whole workspace's, whichever desk the administrator is working in.
    return withWorkspace(pool, request.staff!.workspaceId, async (tx) => ({ ...(await listAudit(tx, filter, before)), facets: await auditFacets(tx) }), { unscoped: true });
  });

  app.get("/v1/admin/audit/export", adminOnly, async (request, reply) => {
    const filter = filterQuery.parse(request.query);
    const staff = request.staff!;
    const { csv } = await withWorkspace(pool, staff.workspaceId, (tx) => exportAudit(tx, staff, filter), { unscoped: true });
    const name = `audit-log${filter.from ? `-from-${filter.from}` : ""}${filter.to ? `-to-${filter.to}` : ""}.csv`;
    return reply
      .header("content-type", "text/csv; charset=utf-8")
      .header("content-disposition", `attachment; filename="${name}"`)
      .header("cache-control", "no-store")
      .send(csv);
  });
}
