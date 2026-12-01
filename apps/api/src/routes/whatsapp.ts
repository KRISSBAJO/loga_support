import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError, unauthorized } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";
import { connectWhatsApp, disconnectWhatsApp, fromMeta, ticketWhatsApp, webhookVerified, whatsappEvent, whatsappOverview, type WhatsAppOptions } from "../services/whatsapp.ts";

// WhatsApp with customers.
//
//   GET    /v1/admin/whatsapp              the connected number, and what to paste into Meta
//   PUT    /v1/admin/whatsapp              connect a number, or change its setup
//   DELETE /v1/admin/whatsapp              disconnect it
//   GET    /v1/agent/tickets/:id/whatsapp  for a request that came by WhatsApp: the number, the 24-hour window, how replies went
//   GET    /v1/whatsapp/:workspace/webhook Meta checks the address (once)
//   POST   /v1/whatsapp/:workspace/webhook Meta posts messages and delivery reports, signed

const connectBody = z.object({
  phone_number_id: z.string().trim().regex(/^[0-9]{5,30}$/, "The phone number ID is a long number, found in the Meta app under WhatsApp, API setup.").optional(),
  access_token: z.string().trim().min(20).max(1000).optional(),
  app_secret: z.string().trim().min(16).max(200).optional(),
  application_id: z.uuid().optional(),
  template_name: z.string().trim().regex(/^[a-z0-9_]{1,512}$/, "A template name is lower-case letters, numbers and underscores.").nullable().optional(),
  template_language: z.string().trim().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "A language code looks like en or en_US.").optional(),
});
const idParams = z.object({ id: z.uuid() });
const workspaceParams = z.object({ workspace: z.uuid() });

export function registerWhatsAppApi(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore, fetchImpl: typeof fetch = fetch): void {
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const staff = { preHandler: [requireStaff(pool, config)] };
  const options: WhatsAppOptions = { secretsKey: config.secretsKey, fetch: fetchImpl, apiBase: config.whatsappApiUrl };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });

  app.get("/v1/admin/whatsapp", admin, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => whatsappOverview(tx, config.publicApiUrl, request.staff!.workspaceId)),
  );
  app.put("/v1/admin/whatsapp", admin, async (request) => {
    const body = connectBody.parse(request.body);
    return withWorkspace(pool, request.staff!.workspaceId, async (tx) => {
      await connectWhatsApp(tx, actor(request), options, body);
      return whatsappOverview(tx, config.publicApiUrl, request.staff!.workspaceId);
    });
  });
  app.delete("/v1/admin/whatsapp", admin, async (request, reply) => {
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => disconnectWhatsApp(tx, actor(request)));
    return reply.code(204).send();
  });

  app.get("/v1/agent/tickets/:id/whatsapp", staff, (request) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => ticketWhatsApp(tx, idParams.parse(request.params).id)),
  );

  // ---- Meta calls us. The body is kept as it was sent: the signature is over those exact bytes. ----
  app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_request, body, done) => done(null, body));

    scope.get("/v1/whatsapp/:workspace/webhook", async (request, reply) => {
      const { workspace } = workspaceParams.parse(request.params);
      const query = request.query as Record<string, string | undefined>;
      if (query["hub.mode"] !== "subscribe" || !(await webhookVerified(pool, workspace, query["hub.verify_token"]))) {
        throw unauthorized("That verify token is not this workspace's.");
      }
      return reply.type("text/plain").send(String(query["hub.challenge"] ?? "").slice(0, 200));
    });

    // Always 200 once signed: Meta sends again whatever is not answered quickly,
    // and a repeat is recognised and left.
    scope.post("/v1/whatsapp/:workspace/webhook", async (request, reply) => {
      const { workspace } = workspaceParams.parse(request.params);
      const raw = typeof request.body === "string" ? request.body : "";
      const signed = await fromMeta(pool, config.secretsKey, workspace, request.headers["x-hub-signature-256"] as string | undefined, raw);
      if (!signed) throw unauthorized("That request is not signed by WhatsApp for this workspace.");
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new DomainError(400, "invalid_request", "The request is not valid.");
      }
      const taken = await whatsappEvent(pool, options, store, workspace, body);
      return reply.code(200).send(taken);
    });
  });
}
