import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { APP_TOKEN_PREFIX, sessionToken, signInStaff, signInWithLink, signOutStaff, type SignInResult } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { exchangeAppCode, SsoError } from "../services/sso.ts";

// Signing in from a native app. The same checks as the browser's sign-in, but
// the session comes back as a token the app keeps in its secure storage and
// sends as `Authorization: Bearer lxp_st_...`, instead of a cookie. Every
// staff route accepts it.
//
//   POST   /v1/staff/app-sessions        email and password
//   POST   /v1/staff/app-sessions/link   the token from an emailed sign-in link
//   POST   /v1/staff/app-sessions/sso    the one-time code single sign-on handed back, and the app's secret
//   DELETE /v1/staff/app-sessions        sign this app out

const passwordBody = z.object({
  workspace: z.string().trim().min(1).max(40).optional(),
  email: z.email().max(320),
  password: z.string().min(1).max(500),
});
const linkBody = z.object({
  token: z.string().min(20).max(200),
  workspace: z.string().trim().min(1).max(40).optional(),
});

/** 200 with the token, or 200 with the person's workspaces when they must choose one. */
export const appSessionReply = (result: SignInResult) =>
  "workspaces" in result ? result : { token: result.session.token, expires_at: result.session.expiresAt, token_type: "Bearer" as const };

export function registerAppSessionApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const signInLimit = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  app.post("/v1/staff/app-sessions", signInLimit, async (request) => appSessionReply(await signInStaff(pool, passwordBody.parse(request.body), "app")));

  app.post("/v1/staff/app-sessions/link", signInLimit, async (request) => appSessionReply(await signInWithLink(pool, linkBody.parse(request.body), "app")));

  /** Single sign-on, finished: the code the browser brought back to the app, and the secret whose hash started it. */
  app.post("/v1/staff/app-sessions/sso", signInLimit, async (request) => {
    const body = z.object({ code: z.string().min(20).max(200), verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/) }).parse(request.body);
    try {
      return appSessionReply({ session: await exchangeAppCode(pool, body) });
    } catch (error) {
      if (error instanceof SsoError) throw new DomainError(401, "sso_code_expired", "This sign-in has expired or was already used. Start single sign-on again.");
      throw error;
    }
  });

  /** Ends this app's session. Saying so twice, or with no token, is fine. */
  app.delete("/v1/staff/app-sessions", async (request, reply) => {
    const token = sessionToken(request);
    if (token?.startsWith(APP_TOKEN_PREFIX)) await signOutStaff(pool, token);
    return reply.code(204).send();
  });
}
