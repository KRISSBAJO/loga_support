import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { createIncident, getIncident, INCIDENT_STATUSES, linkTicket, listIncidents, postUpdate, unlinkTicket } from "../services/incidents.ts";

// Incidents, for the desk a person is working in.

const createBody = z.object({
  title: z.string().trim().min(1).max(200),
  summary: z.string().trim().max(5_000).nullable().optional(),
  ticket_ids: z.array(z.uuid()).max(50).optional(),
});
const updateBody = z.object({
  body: z.string().trim().min(1).max(5_000),
  audience: z.enum(["customers", "team"]),
  status: z.enum(INCIDENT_STATUSES).optional(),
  resolve_requests: z.boolean().optional(),
});
const idParams = z.object({ id: z.uuid() });
const linkParams = z.object({ id: z.uuid(), ticketId: z.uuid() });

export function registerIncidentsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staffOnly = { preHandler: requireStaff(pool, config) };
  const manageOnly = { preHandler: [requireStaff(pool, config), requirePermission("incidents.manage")] };
  const actor = (request: { staff?: { workspaceId: string; membershipId: string } }) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/agent/incidents", staffOnly, async (request) => ({
    incidents: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listIncidents(tx)),
  }));

  app.post("/v1/agent/incidents", manageOnly, async (request, reply) => {
    const body = createBody.parse(request.body);
    const incident = await withWorkspace(pool, request.staff!.workspaceId, (tx) =>
      createIncident(tx, actor(request), { title: body.title, summary: body.summary, ticketIds: body.ticket_ids }),
    );
    return reply.code(201).send(incident);
  });

  app.get("/v1/agent/incidents/:id", staffOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => getIncident(tx, id));
  });

  app.post("/v1/agent/incidents/:id/updates", manageOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = updateBody.parse(request.body);
    const incident = await withWorkspace(pool, request.staff!.workspaceId, (tx) =>
      postUpdate(tx, actor(request), id, { body: body.body, audience: body.audience, status: body.status, resolveRequests: body.resolve_requests }),
    );
    return reply.code(201).send(incident);
  });

  app.put("/v1/agent/incidents/:id/tickets/:ticketId", manageOnly, async (request, reply) => {
    const { id, ticketId } = linkParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => linkTicket(tx, actor(request), id, ticketId));
    return reply.code(204).send();
  });

  app.delete("/v1/agent/incidents/:id/tickets/:ticketId", manageOnly, async (request, reply) => {
    const { id, ticketId } = linkParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => unlinkTicket(tx, actor(request), id, ticketId));
    return reply.code(204).send();
  });
}
