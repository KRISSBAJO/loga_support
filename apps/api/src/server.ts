import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { createObjectStore, type ObjectStore, type Pool } from "@logaxp/db";
import { createAiClient } from "./ai/client.ts";
import type { AiClient } from "./ai/types.ts";
import type { Config } from "./config.ts";
import { DomainError } from "./lib/errors.ts";
import { StreamHub } from "./lib/stream.ts";
import { registerAdminApi } from "./routes/admin.ts";
import { registerEmployeeDeskApi } from "./routes/employeeDesk.ts";
import { registerSlaApi } from "./routes/sla.ts";
import { registerReportsApi } from "./routes/reports.ts";
import { registerKnowledgeApi } from "./routes/knowledge.ts";
import { registerIncidentsApi } from "./routes/incidents.ts";
import { registerOrganizationsApi } from "./routes/organizations.ts";
import { registerAutomationApi } from "./routes/automation.ts";
import { registerAlertsApi } from "./routes/alerts.ts";
import { registerAuditApi } from "./routes/audit.ts";
import { registerChannelsApi } from "./routes/channels.ts";
import { registerDemoApi } from "./routes/demo.ts";
import { registerDirectoryApi } from "./routes/directory.ts";
import { registerDiscoveryApi } from "./routes/discovery.ts";
import { registerDomainApi } from "./routes/domains.ts";
import { registerRetentionApi } from "./routes/retention.ts";
import { registerScimApi } from "./routes/scim.ts";
import { registerSendingDomainApi } from "./routes/sendingDomain.ts";
import { registerWidgetApi } from "./routes/widget.ts";
import { registerRolesApi } from "./routes/roles.ts";
import { registerSsoApi } from "./routes/sso.ts";
import { lookupTxt, type TxtLookup } from "./services/domains.ts";
import { registerBillingApi } from "./routes/billing.ts";
import { registerBrandingApi } from "./routes/branding.ts";
import { registerFieldsApi } from "./routes/fields.ts";
import { registerTeamApi } from "./routes/team.ts";
import { registerUsageApi } from "./routes/usage.ts";
import { registerWebhookApi } from "./routes/webhooks.ts";
import { registerAgentApi } from "./routes/agent.ts";
import { registerFileRoutes } from "./routes/files.ts";
import { registerInboundApi } from "./routes/inbound.ts";
import { registerNotificationsApi } from "./routes/notifications.ts";
import { registerOncallApi } from "./routes/oncall.ts";
import { registerHomeApi } from "./routes/home.ts";
import { registerPasswordApi } from "./routes/password.ts";
import { registerAppSessionApi } from "./routes/appSessions.ts";
import { registerCallsApi } from "./routes/calls.ts";
import { registerRatingsApi } from "./routes/ratings.ts";
import { registerWhatsAppApi } from "./routes/whatsapp.ts";
import { registerCustomerLinksApi } from "./routes/customerLinks.ts";
import { registerReplyByApi } from "./routes/replyBy.ts";
import { registerSocialApi } from "./routes/social.ts";
import { registerVoiceApi } from "./routes/voice.ts";
import { registerAiAgentApi } from "./routes/aiAgent.ts";
import { registerCalendarApi } from "./routes/calendar.ts";
import { registerOpsApi } from "./routes/ops.ts";
import { registerSiteAdminApi } from "./routes/siteAdmin.ts";
import { registerPortalApi } from "./routes/portal.ts";
import { registerSignupApi } from "./routes/signup.ts";
import { registerServerApi } from "./routes/serverApi.ts";

export interface AppOptions {
  logger?: boolean;
  /** Supply a started hub to enable live push. Without one, streams only carry presence. */
  hub?: StreamHub;
  /** Where attachment bytes are kept. Defaults to the configured store. */
  store?: ObjectStore;
  /** The model client. Defaults to the providers configured in the environment. */
  ai?: AiClient;
  /** How the payment providers are called. Tests pass a stand-in. */
  billingFetch?: typeof fetch;
  /** Stands in for the network when a workspace's identity provider is called. */
  ssoFetch?: typeof fetch;
  /** Stands in for the push services, the text services and Teams. */
  pushFetch?: typeof fetch;
  /** Stands in for Slack. */
  slackFetch?: typeof fetch;
  /** Stands in for WhatsApp (Meta). */
  whatsappFetch?: typeof fetch;
  /** Stands in for Meta (Messenger, Instagram) and Telegram. */
  socialFetch?: typeof fetch;
  /** Stands in for Patvero, which hosts calls. */
  videoFetch?: typeof fetch;
  /** Stands in for DNS when a custom domain or a sending address is checked. */
  txtLookup?: TxtLookup;
}

export async function buildApp(pool: Pool, config: Config, options: AppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 256 * 1024,
    // Open event streams must not hold up a shutdown.
    forceCloseConnections: true,
  });
  const hub = options.hub ?? new StreamHub();
  const store = options.store ?? createObjectStore();
  const ai = options.ai ?? createAiClient(config.ai);
  const billingFetch = options.billingFetch ?? fetch;

  await app.register(cookie);
  // In-memory counters: correct for one API process. Move to a shared store
  // before running more than one.
  await app.register(rateLimit, { max: config.rateLimits.global, timeWindow: "1 minute" });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      return reply
        .code(error.status)
        .send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (error instanceof ZodError) {
      return reply.code(400).send({
        error: {
          code: "invalid_request",
          message: "The request is not valid.",
          details: error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
        },
      });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (typeof status === "number" && status >= 400 && status < 500) {
      const code = status === 429 ? "rate_limited" : "bad_request";
      return reply.code(status).send({ error: { code, message: (error as Error).message } });
    }
    request.log.error(error);
    return reply.code(500).send({ error: { code: "internal_error", message: "Something went wrong." } });
  });

  app.get("/health", async () => {
    await pool.query("SELECT 1");
    return { ok: true };
  });

  registerServerApi(app, pool, config);
  registerFileRoutes(app, pool, config, store);
  registerAgentApi(app, pool, config, hub, store, ai);
  registerAdminApi(app, pool, config, store);
  registerOpsApi(app, pool, config);
  registerSiteAdminApi(app, pool, config);
  registerPortalApi(app, pool, config);
  registerInboundApi(app, pool, config);
  registerSignupApi(app, pool, config);
  registerTeamApi(app, pool, config, billingFetch);
  registerBillingApi(app, pool, config, billingFetch);
  registerWebhookApi(app, pool, config);
  registerBrandingApi(app, pool, config, store);
  registerFieldsApi(app, pool, config);
  registerEmployeeDeskApi(app, pool, config);
  registerSlaApi(app, pool, config);
  registerReportsApi(app, pool, config);
  registerRatingsApi(app, pool, config);
  registerWhatsAppApi(app, pool, config, store, options.whatsappFetch);
  registerCustomerLinksApi(app, pool, config);
  registerReplyByApi(app, pool, config);
  registerSocialApi(app, pool, config, store, options.socialFetch);
  registerVoiceApi(app, pool, config, options.socialFetch);
  registerAiAgentApi(app, pool, config, ai);
  registerKnowledgeApi(app, pool, config);
  registerIncidentsApi(app, pool, config);
  registerOrganizationsApi(app, pool, config);
  registerAutomationApi(app, pool, config);
  registerAuditApi(app, pool, config);
  registerRetentionApi(app, pool, config);
  registerRolesApi(app, pool, config);
  registerDomainApi(app, pool, config, options.txtLookup ?? lookupTxt);
  registerSendingDomainApi(app, pool, config, options.txtLookup ?? lookupTxt);
  registerWidgetApi(app, pool, config);
  registerDemoApi(app, pool, config);
  registerScimApi(app, pool, config);
  registerChannelsApi(app, pool, config);
  registerDirectoryApi(app, pool, config);
  registerAlertsApi(app, pool, config, options.slackFetch ? { slackFetch: options.slackFetch } : {});
  registerDiscoveryApi(app, pool, config, ai);
  registerNotificationsApi(app, pool, config, options.pushFetch ? { pushFetch: options.pushFetch } : {});
  registerOncallApi(app, pool, config, options.pushFetch ? { fetch: options.pushFetch } : {});
  registerHomeApi(app, pool, config);
  registerPasswordApi(app, pool, config);
  registerAppSessionApi(app, pool, config);
  registerCallsApi(app, pool, config, { fetch: options.videoFetch ?? fetch, checkAddresses: !options.videoFetch });
  registerCalendarApi(app, pool, config);
  // A stand-in provider in tests has no real address, so only the real fetch has its addresses looked up.
  registerSsoApi(app, pool, config, { fetch: options.ssoFetch ?? fetch, checkAddresses: !options.ssoFetch });
  registerUsageApi(app, pool, config, store);

  return app;
}
