import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import {
  createOrganization,
  deleteOrganization,
  getOrganization,
  listOrganizations,
  setContactOrganization,
  updateOrganization,
} from "../services/organizations.ts";

// Customer organizations. They exist on the customer desk only: an employee
// desk has departments and managers, not customer companies.

const name = z.string().trim().min(1).max(200);
const domains = z.array(z.string().trim().min(1).max(253)).max(20);
const notes = z.string().trim().max(5_000).nullable();
const createBody = z.object({ name, domains: domains.optional(), notes: notes.optional() });
const updateBody = z
  .object({ name, domains, notes })
  .partial()
  .refine((changes) => Object.keys(changes).length > 0, "Nothing to change.");
const idParams = z.object({ id: z.uuid() });
const memberBody = z.object({ organization_id: z.uuid().nullable() });
const searchQuery = z.object({ q: z.string().trim().max(100).optional() });

async function customerDeskOnly(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.desk !== "customer") {
    throw new DomainError(404, "not_found", "Organizations belong to customer support.");
  }
}

export function registerOrganizationsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staffOnly = { preHandler: [requireStaff(pool, config), customerDeskOnly] };
  const manageOnly = { preHandler: [requireStaff(pool, config), customerDeskOnly, requirePermission("customers.manage")] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });

  app.get("/v1/agent/organizations", staffOnly, async (request) => {
    const { q } = searchQuery.parse(request.query);
    return { organizations: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listOrganizations(tx, q || undefined)) };
  });

  app.post("/v1/agent/organizations", manageOnly, async (request, reply) => {
    const body = createBody.parse(request.body);
    const made = await withWorkspace(pool, request.staff!.workspaceId, (tx) => createOrganization(tx, actor(request), body));
    return reply.code(201).send(made);
  });

  app.get("/v1/agent/organizations/:id", staffOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => getOrganization(tx, id));
  });

  app.patch("/v1/agent/organizations/:id", manageOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    const changes = updateBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => updateOrganization(tx, actor(request), id, changes));
  });

  app.delete("/v1/agent/organizations/:id", staffOnly, async (request, reply) => {
    if (!request.staff!.permissions.includes("data.manage")) {
      throw new DomainError(403, "permission_required", "Your role does not allow deleting an organization.");
    }
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteOrganization(tx, actor(request), id));
    return reply.code(204).send();
  });

  /** Says which organization a customer belongs to; null takes them out of theirs. */
  app.put("/v1/agent/contacts/:id/organization", manageOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = memberBody.parse(request.body);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => setContactOrganization(tx, actor(request), id, body.organization_id));
    return reply.code(204).send();
  });
}
