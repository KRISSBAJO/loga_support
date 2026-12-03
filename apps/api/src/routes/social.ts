import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type ObjectStore, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError, unauthorized } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";
import {
  connectMeta,
  connectTelegram,
  disconnectMeta,
  disconnectTelegram,
  fromMetaPage,
  fromTelegram,
  metaEvent,
  metaWebhookVerified,
  socialOverview,
  telegramUpdate,
  type SocialOptions,
} from "../services/social.ts";

// Facebook Messenger, Instagram and Telegram with customers.
//
//   GET    /v1/admin/social             the connected page and bot, and what to enter in Meta
//   PUT    /v1/admin/social/meta        connect the Facebook Page (Messenger, and Instagram through it), or change it
//   DELETE /v1/admin/social/meta        disconnect it
//   PUT    /v1/admin/social/telegram    connect the Telegram bot, or change it
//   DELETE /v1/admin/social/telegram    disconnect it
//   GET    /v1/meta/:workspace/webhook       Meta checks the address (once)
//   POST   /v1/meta/:workspace/webhook       Meta posts Messenger and Instagram messages, signed
//   POST   /v1/telegram/:workspace/webhook   Telegram posts updates, with our secret

const metaBody = z.object({
  page_id: z.string().trim().regex(/^[0-9]{5,30}$/, "The Page ID is a long number, found in the page's About section or Meta Business settings.").optional(),
  access_token: z.string().trim().min(20).max(1000).optional(),
  app_secret: z.string().trim().min(16).max(200).optional(),
  application_id: z.uuid().optional(),
  messenger_enabled: z.boolean().optional(),
  instagram_enabled: z.boolean().optional(),
});
const telegramBody = z.object({
  bot_token: z.string().trim().regex(/^[0-9]{5,20}:[A-Za-z0-9_-]{20,100}$/, "A bot token looks like 123456789:AA… and comes from @BotFather.").optional(),
  application_id: z.uuid().optional(),
});
const workspaceParams = z.object({ workspace: z.uuid() });

export function registerSocialApi(app: FastifyInstance, pool: Pool, config: Config, store: ObjectStore, fetchImpl: typeof fetch = fetch): void {
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const options: SocialOptions = {
    secretsKey: config.secretsKey,
    fetch: fetchImpl,
    graphBase: config.whatsappApiUrl,
    telegramBase: config.telegramApiUrl,
    publicApiUrl: config.publicApiUrl,
  };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });
  const overview = (request: FastifyRequest) =>
    withWorkspace(pool, request.staff!.workspaceId, (tx) => socialOverview(tx, options, request.staff!.workspaceId));

  app.get("/v1/admin/social", admin, overview);
  app.put("/v1/admin/social/meta", admin, async (request) => {
    const body = metaBody.parse(request.body);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => connectMeta(tx, actor(request), options, body));
    return overview(request);
  });
  app.delete("/v1/admin/social/meta", admin, async (request, reply) => {
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => disconnectMeta(tx, actor(request)));
    return reply.code(204).send();
  });
  app.put("/v1/admin/social/telegram", admin, async (request) => {
    const body = telegramBody.parse(request.body);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => connectTelegram(tx, actor(request), options, body));
    return overview(request);
  });
  app.delete("/v1/admin/social/telegram", admin, async (request, reply) => {
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => disconnectTelegram(tx, actor(request), options));
    return reply.code(204).send();
  });

  // ---- Meta and Telegram call us. Meta's body is kept as sent: the signature is over those bytes. ----
  app.register(async (scope) => {
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: 1024 * 1024 }, (_request, body, done) => done(null, body));
    const parse = (raw: string) => {
      try {
        return JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new DomainError(400, "invalid_request", "The request is not valid.");
      }
    };

    scope.get("/v1/meta/:workspace/webhook", async (request, reply) => {
      const { workspace } = workspaceParams.parse(request.params);
      const query = request.query as Record<string, string | undefined>;
      if (query["hub.mode"] !== "subscribe" || !(await metaWebhookVerified(pool, workspace, query["hub.verify_token"]))) {
        throw unauthorized("That verify token is not this workspace's.");
      }
      return reply.type("text/plain").send(String(query["hub.challenge"] ?? "").slice(0, 200));
    });

    // Always 200 once signed: Meta sends again whatever is not answered, and a repeat is recognised.
    scope.post("/v1/meta/:workspace/webhook", async (request, reply) => {
      const { workspace } = workspaceParams.parse(request.params);
      const raw = typeof request.body === "string" ? request.body : "";
      if (!(await fromMetaPage(pool, config.secretsKey, workspace, request.headers["x-hub-signature-256"] as string | undefined, raw))) {
        throw unauthorized("That request is not signed by Meta for this workspace.");
      }
      return reply.code(200).send(await metaEvent(pool, options, store, workspace, parse(raw)));
    });

    scope.post("/v1/telegram/:workspace/webhook", async (request, reply) => {
      const { workspace } = workspaceParams.parse(request.params);
      const auth = await fromTelegram(pool, workspace, request.headers["x-telegram-bot-api-secret-token"] as string | undefined);
      if (!auth) throw unauthorized("That update is not from this workspace's Telegram bot.");
      const raw = typeof request.body === "string" ? request.body : "";
      return reply.code(200).send(await telegramUpdate(pool, options, store, workspace, auth, parse(raw)));
    });
  });
}
