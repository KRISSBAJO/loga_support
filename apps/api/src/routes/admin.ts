import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError } from "../lib/errors.ts";
import {
  addContextField,
  applicationsOverview,
  applicationSupportTopics,
  createApiKey,
  createApplication,
  createSigningSecret,
  eraseContact,
  removeContextField,
  revokeCredential,
  saveApplicationSupportTopic,
} from "../services/admin.ts";
import { aiUsage } from "../services/ai.ts";
import { removeStoredFiles } from "../services/attachments.ts";
import { createTicket } from "../services/tickets.ts";

// Workspace administration. Every route needs a staff session whose role is
// admin; the workspace still comes only from that session.

const idParams = z.object({ id: z.uuid() });
const supportTopicParams = idParams.extend({ key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/) });
const supportTopicBody = z.object({
  label: z.string().trim().min(1).max(80), queue_id: z.uuid(), visible: z.boolean(), position: z.number().int().min(0).max(100),
});
const aiSettingBody = z.object({ enabled: z.boolean() });
// A credential is created on purpose and says what it is for.
const credentialBody = z.object({ name: z.string().trim().min(1).max(60) });
const contextFieldBody = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, "Use lowercase letters, digits and underscores, starting with a letter."),
  label: z.string().trim().min(1).max(80),
  value_type: z.enum(["string", "number", "boolean", "timestamp"]),
});

export function registerAdminApi(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore): void {
  const adminOnly = { preHandler: [requireStaff(pool, config), requirePermission("developer.manage")] };
  const settingsOnly = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const supportTopicAdmin = { preHandler: [...adminOnly.preHandler, requirePermission("settings.manage")] };
  const dataOnly = { preHandler: [requireStaff(pool, config), requirePermission("data.manage")] };
  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });

  app.get("/v1/admin/applications", adminOnly, async (request) => {
    const actor = actorOf(request);
    return { applications: await withWorkspace(pool, actor.workspaceId, (tx) => applicationsOverview(tx)) };
  });

  app.get("/v1/admin/applications/:id/support-topics", supportTopicAdmin, async (request) => {
    const { id } = idParams.parse(request.params);
    return withWorkspace(pool, request.staff!.workspaceId, async (tx) => {
      const topics = await applicationSupportTopics(tx, id);
      const queues = await tx.query<{ id: string; name: string; is_fallback: boolean }>(
        "SELECT id, name, is_fallback FROM teams WHERE desk = 'customer' ORDER BY lower(name), id",
      );
      return { topics, queues: queues.rows };
    });
  });

  app.post("/v1/admin/applications/:id/support-topics", supportTopicAdmin, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const actor = actorOf(request);
    const topic = supportTopicBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, (tx) => saveApplicationSupportTopic(tx, actor, id, topic));
    return reply.code(204).send();
  });

  app.put("/v1/admin/applications/:id/support-topics/:key", supportTopicAdmin, async (request, reply) => {
    const { id, key } = supportTopicParams.parse(request.params);
    const actor = actorOf(request);
    const topic = supportTopicBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, (tx) => saveApplicationSupportTopic(tx, actor, id, { ...topic, key }));
    return reply.code(204).send();
  });

  app.post("/v1/admin/applications", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const input = z.object({
      name: z.string().trim().min(2).max(80),
      slug: z.string().trim().regex(/^[a-z][a-z0-9-]{1,62}$/).refine((slug) => slug !== "employee-portal", "Choose a different identifier."),
    }).parse(request.body);
    const result = await withWorkspace(pool, actor.workspaceId, (tx) => createApplication(tx, actor, input.name, input.slug));
    return reply.code(201).send(result);
  });

  // The response to these two is the only time the secret is ever shown.
  app.post("/v1/admin/environments/:id/api-keys", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const { name } = credentialBody.parse(request.body);
    const created = await withWorkspace(pool, actor.workspaceId, (tx) => createApiKey(tx, actor, id, name));
    return reply.code(201).header("cache-control", "no-store").send(created);
  });

  app.post("/v1/admin/environments/:id/signing-secrets", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const { name } = credentialBody.parse(request.body);
    const created = await withWorkspace(pool, actor.workspaceId, (tx) =>
      createSigningSecret(tx, actor, id, name, config.secretsKey),
    );
    return reply.code(201).header("cache-control", "no-store").send(created);
  });

  app.delete("/v1/admin/credentials/:id", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, actor.workspaceId, (tx) => revokeCredential(tx, actor, id));
    return reply.code(204).send();
  });

  app.post("/v1/admin/applications/:id/context-fields", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const body = contextFieldBody.parse(request.body);
    const created = await withWorkspace(pool, actor.workspaceId, (tx) =>
      addContextField(tx, actor, id, { key: body.key, label: body.label, valueType: body.value_type }),
    );
    return reply.code(201).send(created);
  });

  app.delete("/v1/admin/context-fields/:id", adminOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, actor.workspaceId, (tx) => removeContextField(tx, actor, id));
    return reply.code(204).send();
  });

  /** Whether AI assistance is on for this workspace, and what it has used in the last 30 days. */
  app.get("/v1/admin/ai", settingsOnly, async (request) => {
    const actor = actorOf(request);
    return withWorkspace(pool, actor.workspaceId, async (tx) => {
      const setting = await tx.query<{ ai_enabled: boolean }>("SELECT ai_enabled FROM workspaces");
      return { enabled: setting.rows[0]!.ai_enabled, usage: await aiUsage(tx) };
    });
  });

  /** Turning AI off stops this workspace's tickets being sent to any model provider. */
  app.put("/v1/admin/ai", settingsOnly, async (request, reply) => {
    const actor = actorOf(request);
    const { enabled } = aiSettingBody.parse(request.body);
    await withWorkspace(pool, actor.workspaceId, async (tx) => {
      await tx.query("UPDATE workspaces SET ai_enabled = $1", [enabled]);
      await tx.query(
        `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data)
         VALUES ($1, 'staff', $2, 'workspace.ai_setting_changed', $3)`,
        [actor.workspaceId, actor.membershipId, JSON.stringify({ enabled })],
      );
    });
    return reply.code(204).send();
  });

  /**
   * Creates a sample ticket in the sandbox environment, so a new workspace can
   * see how a request looks before its application is connected. The sample
   * customer has no email address, so nothing is ever sent to anyone.
   */
  app.post("/v1/admin/test-ticket", settingsOnly, async (request, reply) => {
    const actor = actorOf(request);
    const ticket = await withWorkspace(pool, actor.workspaceId, async (tx) => {
      const sandbox = await tx.query<{ id: string; application_id: string }>(
        "SELECT id, application_id FROM environments WHERE name = 'sandbox' ORDER BY created_at LIMIT 1",
      );
      const environment = sandbox.rows[0];
      if (!environment) throw new DomainError(409, "no_application", "Connect an application first.");
      return createTicket(tx, {
        workspaceId: actor.workspaceId,
        applicationId: environment.application_id,
        environmentId: environment.id,
        customer: { externalUserId: "sample-customer", name: "Sample Customer" },
        subject: "Sample request: can you see this?",
        body: "This is a sample request created from your workspace. Try assigning it to yourself, adding an internal note, and replying. The sample customer has no email address, so nothing is sent.",
        contextSource: "server_api",
        channel: "api",
        actor: { type: "staff", id: actor.membershipId },
      });
    });
    return reply.code(201).send({ id: ticket.id, reference: ticket.reference });
  });

  /** Permanently erases a customer's personal data. */
  app.post("/v1/admin/contacts/:id/erase", dataOnly, async (request) => {
    const actor = actorOf(request);
    const { id } = idParams.parse(request.params);
    const erased = await withWorkspace(pool, actor.workspaceId, (tx) => eraseContact(tx, actor, id), { unscoped: true });
    await removeStoredFiles(store, erased.storageKeys);
    return erased.counts;
  });
}
