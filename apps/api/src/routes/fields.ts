import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { createField, FIELD_TYPES, listFields, updateField, validateFieldValues, writeFieldValues } from "../services/fields.ts";
import { recordEvent } from "../services/tickets.ts";

// Custom fields. Administrators define them; any agent fills them in on a request.

const idParams = z.object({ id: z.uuid() });
const label = z.string().trim().min(1).max(60);
const options = z.array(z.string().max(80)).max(50);
const createBody = z.object({
  label,
  key: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,62}$/, "Use lowercase letters, digits and underscores, starting with a letter.")
    .optional(),
  type: z.enum(FIELD_TYPES),
  options: options.optional(),
});
const updateBody = z
  .object({ label: label.optional(), options: options.optional(), archived: z.boolean().optional() })
  .refine((body) => Object.keys(body).length > 0, "Nothing to change.");
export const fieldValuesSchema = z.record(z.string().max(63), z.union([z.string(), z.number(), z.boolean(), z.null()]));
const valuesBody = z.object({ values: fieldValuesSchema });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export function registerFieldsApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staffOnly = { preHandler: requireStaff(pool, config) };
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/admin/fields", adminOnly, async (request) => ({
    fields: await withWorkspace(pool, request.staff!.workspaceId, (tx) => listFields(tx, { includeArchived: true })),
  }));

  app.post("/v1/admin/fields", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const body = createBody.parse(request.body);
    const created = await withWorkspace(pool, actor.workspaceId, (tx) => createField(tx, actor, body));
    return reply.code(201).send(created);
  });

  app.patch("/v1/admin/fields/:id", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const body = updateBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, (tx) => updateField(tx, actor, id, body));
    return reply.code(204).send();
  });

  /** Sets or clears fields on one request. A null clears a field. */
  app.put("/v1/agent/tickets/:id/fields", staffOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const { values } = valuesBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, async (tx) => {
      const checked = await validateFieldValues(tx, values);
      await writeFieldValues(tx, id, checked);
      await recordEvent(tx, actor.workspaceId, id, "ticket.fields_changed", { type: "staff", id: actor.membershipId }, {
        fields: [...Object.keys(checked.set), ...checked.clear],
      });
    });
    return reply.code(204).send();
  });
}
