import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { createRule, deleteRule, listRules, ruleRuns, updateRule } from "../services/automation.ts";

// Automation rules, for the desk an administrator is working in.

const text = (max: number) => z.string().trim().min(1).max(max);
const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set_queue"), team_id: z.uuid() }),
  z.object({ type: z.literal("assign"), membership_id: z.uuid() }),
  z.object({ type: z.literal("add_note"), body: text(5_000) }),
  z.object({ type: z.literal("send_reply"), body: text(5_000) }),
  z.object({ type: z.literal("resolve"), reason: text(500) }),
]);
const ruleBody = z.object({
  name: text(120),
  enabled: z.boolean(),
  mode: z.enum(["test", "live"]),
  trigger: z.enum(["request_created", "customer_replied", "waiting_on_customer"]),
  wait_hours: z.number().int().min(1).max(2160).nullable().optional(),
  conditions: z
    .object({
      topic: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "A topic is lowercase letters, digits and underscores."),
      application_id: z.uuid(),
      organization_id: z.uuid(),
      team_id: z.uuid(),
      contains: text(300),
    })
    .partial()
    .strict(),
  actions: z.array(action).min(1, "A rule needs at least one action.").max(5),
});
const idParams = z.object({ id: z.uuid() });

async function requireAdmin(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}

export function registerAutomationApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdmin] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });

  app.get("/v1/admin/automations", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => listRules(tx, request.staff!.desk)));

  app.post("/v1/admin/automations", adminOnly, async (request, reply) => {
    const body = ruleBody.parse(request.body);
    const rule = await withWorkspace(pool, request.staff!.workspaceId, (tx) => createRule(tx, actor(request), request.staff!.desk, body));
    return reply.code(201).send(rule);
  });

  app.put("/v1/admin/automations/:id", adminOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = ruleBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, (tx) => updateRule(tx, actor(request), request.staff!.desk, id, body));
  });

  app.delete("/v1/admin/automations/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteRule(tx, actor(request), id));
    return reply.code(204).send();
  });

  app.get("/v1/admin/automations/:id/runs", adminOnly, async (request) => {
    const { id } = idParams.parse(request.params);
    return { runs: await withWorkspace(pool, request.staff!.workspaceId, (tx) => ruleRuns(tx, id)) };
  });
}
