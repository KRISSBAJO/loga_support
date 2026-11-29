import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { ALL_PERMISSIONS, requireAdministrator, type Permission } from "../lib/permissions.ts";
import { createRole, deleteRole, listRoles, updateRole } from "../services/roles.ts";

// Roles. Administrators only: no role can grant the power to make roles.

const roleBody = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).nullable().optional(),
  permissions: z.array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]])).max(ALL_PERMISSIONS.length),
});
const idParams = z.object({ id: z.uuid() });

export function registerRolesApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdministrator] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });
  // Roles are the whole workspace's, whichever desk the administrator is working in.
  const whole = { unscoped: true };

  app.get("/v1/admin/roles", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, listRoles, whole));

  app.post("/v1/admin/roles", adminOnly, async (request, reply) => {
    const body = roleBody.parse(request.body);
    return reply.code(201).send(await withWorkspace(pool, request.staff!.workspaceId, (tx) => createRole(tx, actor(request), body), whole));
  });

  app.put("/v1/admin/roles/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = roleBody.parse(request.body);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => updateRole(tx, actor(request), id, body), whole);
    return reply.code(204).send();
  });

  app.delete("/v1/admin/roles/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteRole(tx, actor(request), id), whole);
    return reply.code(204).send();
  });
}
