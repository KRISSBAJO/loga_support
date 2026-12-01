import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff, STAFF_COOKIE } from "../lib/auth.ts";
import { requireAdministrator } from "../lib/permissions.ts";
import { samlMetadata } from "../services/saml.ts";
import { APP_SSO_COOKIE, appHandoff, appReturnAllowed, deleteConnection, finishSaml, finishSso, getConnection, saveConnection, SsoError, startAppHandoff, startSso, type SsoDeps } from "../services/sso.ts";

// Single sign-on: the two addresses a sign-in passes through, and the
// connection's settings. The settings are for administrators only, like
// everything else about who can get in.

const startQuery = z
  .object({
    workspace: z.string().trim().min(1).max(63).optional(),
    email: z.email().max(254).optional(),
    // From the native app: where to send the person back, and the hash of the app's secret (PKCE, S256).
    app_return: z.string().max(300).optional(),
    app_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  })
  .refine((query) => query.workspace || query.email, "Say which workspace or which email address.");
const callbackQuery = z.object({
  code: z.string().min(1).max(4_000).optional(),
  state: z.string().min(10).max(200).optional(),
  // Sent by the provider when the person cancels or it refuses them.
  error: z.string().max(200).optional(),
});
const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/) });
const connectionBody = z.object({
  protocol: z.enum(["oidc", "saml"]).optional(),
  issuer: z.string().trim().min(8).max(500).optional(),
  client_id: z.string().trim().min(1).max(300).optional(),
  saml_entry_point: z.string().trim().min(8).max(1_000).optional(),
  saml_idp_issuer: z.string().trim().min(1).max(1_000).optional(),
  saml_idp_cert: z.string().min(100).max(20_000).optional(),
  client_secret: z.string().min(1).max(2_000).optional(),
  email_domains: z.array(z.string().trim().min(1).max(253)).min(1).max(20),
  enabled: z.boolean(),
  auto_provision: z.boolean(),
  default_desks: z.array(z.enum(["customer", "employee"])).min(1).max(2),
  default_custom_role_id: z.uuid().nullable().optional(),
  enforced: z.boolean(),
});

export function registerSsoApi(app: FastifyInstance, pool: Pool, config: Config, deps: SsoDeps): void {
  const signInLimit = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };
  const home = config.webOrigin.replace(/\/+$/, "");
  /** Back to the sign-in page, which says what went wrong. The code is one of ours, never the provider's text. */
  const failed = (code: string) => `${home}/?sso_error=${encodeURIComponent(code)}`;
  /** Back to the app with its code, or with why not. */
  const toApp = (returnUrl: string, values: Record<string, string>) => {
    const url = new URL(returnUrl);
    for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
    return url.toString();
  };
  // The provider may answer with a form posted from its own site: the cookie must be sent with that, so in production it is SameSite=None.
  const handoffCookie = { httpOnly: true, secure: config.production, sameSite: (config.production ? "none" : "lax") as "none" | "lax", path: "/v1/staff/sso", maxAge: 10 * 60 };
  /** The app's sign-in this browser is part of, if any. Read once: the cookie goes. */
  const handoffOf = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = request.cookies[APP_SSO_COOKIE];
    if (token) reply.clearCookie(APP_SSO_COOKIE, { path: "/v1/staff/sso" });
    return appHandoff(pool, token);
  };

  /** Sends the browser to the workspace's identity provider. */
  app.get("/v1/staff/sso/start", signInLimit, async (request, reply) => {
    const query = startQuery.safeParse(request.query);
    if (!query.success) return reply.redirect(failed("not_set_up"));
    const { app_return: appReturn, app_challenge: appChallenge, ...who } = query.data;
    if (appReturn !== undefined || appChallenge !== undefined) {
      // An app's sign-in needs both, and only to an address of the app's own.
      if (!appReturn || !appChallenge || !appReturnAllowed(appReturn, config.production)) return reply.code(400).send({ error: { code: "bad_app_return", message: "This sign-in can only return to the LogaRelay app." } });
      reply.setCookie(APP_SSO_COOKIE, await startAppHandoff(pool, { returnUrl: appReturn, challenge: appChallenge }), handoffCookie);
    }
    try {
      return reply.redirect(await startSso(pool, config, deps, who));
    } catch (error) {
      if (error instanceof SsoError) {
        if (appReturn) {
          reply.clearCookie(APP_SSO_COOKIE, { path: "/v1/staff/sso" });
          return reply.redirect(toApp(appReturn, { error: error.code }));
        }
        return reply.redirect(failed(error.code));
      }
      throw error;
    }
  });

  /** Where the provider sends the browser back. Starts the session, or says why not. */
  app.get("/v1/staff/sso/callback", signInLimit, async (request, reply) => {
    const query = callbackQuery.safeParse(request.query);
    const forApp = await handoffOf(request, reply);
    if (!query.success || query.data.error || !query.data.code || !query.data.state) {
      const code = query.success && query.data.error ? "cancelled" : "expired";
      return reply.redirect(forApp ? toApp(forApp.returnUrl, { error: code }) : failed(code));
    }
    try {
      const session = await finishSso(pool, config, deps, { code: query.data.code, state: query.data.state }, forApp?.issue);
      if (forApp) return reply.redirect(toApp(forApp.returnUrl, { code: session.token }));
      reply.setCookie(STAFF_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires: session.expiresAt });
      return reply.redirect(`${home}/`);
    } catch (error) {
      if (error instanceof SsoError) return reply.redirect(forApp ? toApp(forApp.returnUrl, { error: error.code }) : failed(error.code));
      throw error;
    }
  });

  // ---- SAML: each workspace has its own name and its own address for answers ----
  void app.register(async (saml) => {
    // A provider posts its answer as a web form. The body is read as text and parsed here,
    // and is bounded: an assertion is a few kilobytes, never megabytes.
    saml.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 256 * 1024 }, (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    });

    /** What a provider can be pointed at to learn this workspace's names. Public: it holds nothing secret. */
    saml.get("/v1/staff/sso/saml/:slug", async (request, reply) => {
      const params = slugParams.safeParse(request.params);
      if (!params.success) return reply.code(404).send();
      return reply.type("application/xml").send(samlMetadata(config, params.data.slug));
    });

    /** Where the provider sends the browser back, carrying its answer. Starts the session, or says why not. */
    saml.post("/v1/staff/sso/saml/:slug/acs", signInLimit, async (request, reply) => {
      const params = slugParams.safeParse(request.params);
      const answer = (request.body as { SAMLResponse?: unknown } | null)?.SAMLResponse;
      const forApp = await handoffOf(request, reply);
      if (!params.success || typeof answer !== "string" || answer.length === 0) return reply.redirect(forApp ? toApp(forApp.returnUrl, { error: "expired" }) : failed("expired"), 303);
      try {
        const session = await finishSaml(pool, config, { slug: params.data.slug, samlResponse: answer }, forApp?.issue);
        if (forApp) return reply.redirect(toApp(forApp.returnUrl, { code: session.token }), 303);
        reply.setCookie(STAFF_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires: session.expiresAt });
        // 303: the browser fetches the desk afresh, and does not send the provider's form on to it.
        return reply.redirect(`${home}/`, 303);
      } catch (error) {
        if (error instanceof SsoError) return reply.redirect(forApp ? toApp(forApp.returnUrl, { error: error.code }) : failed(error.code), 303);
        throw error;
      }
    });
  });

  // ---- Settings ----
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdministrator] };
  const actor = (request: FastifyRequest) => ({ workspaceId: request.staff!.workspaceId, membershipId: request.staff!.membershipId });
  const whole = { unscoped: true };

  app.get("/v1/admin/sso", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, (tx) => getConnection(tx, config), whole));

  app.put("/v1/admin/sso", adminOnly, async (request) => saveConnection(pool, config, deps, actor(request), connectionBody.parse(request.body)));

  app.delete("/v1/admin/sso", adminOnly, async (request, reply) => {
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => deleteConnection(tx, actor(request)), whole);
    return reply.code(204).send();
  });
}
