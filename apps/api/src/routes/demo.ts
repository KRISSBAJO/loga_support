import type { FastifyInstance } from "fastify";
import { customerPortalHost, mintPortalLoginToken, withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { createStaffSession, STAFF_COOKIE } from "../lib/auth.ts";
import { hashToken } from "../lib/secrets.ts";
import { DomainError } from "../lib/errors.ts";
import { exchangeLoginToken, markSessionEmbedded, PORTAL_COOKIE, requirePortal } from "../lib/portalAuth.ts";
import { trustedDeskOrigin } from "../lib/deskOrigin.ts";

// The way into the public demo: no account, no email. A visitor is signed in
// as the demo workspace's visitor, on the desk or in its help center. Those
// sessions can read and cannot write (see requireStaff and requireCustomer).

/** A visitor's session is short: the demo is for looking round, not for living in. */
const DEMO_SESSION_HOURS = 2;

interface Entry {
  workspace_id: string;
  slug: string;
  staff_user_id: string;
  membership_id: string;
  desks: string[];
  contact_id: string | null;
}

const entry = async (pool: Pool) => (await pool.query<Entry>("SELECT * FROM demo_entry()")).rows[0] ?? null;
const noDemo = () => new DomainError(404, "no_demo", "There is no demo to show at the moment.");

export function registerDemoApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const limited = { config: { rateLimit: { max: config.rateLimits.signIn, timeWindow: "1 minute" } } };

  /** Whether there is a demo, and where its help center is. Read by the "View demo" page, which lives on another site. */
  app.get("/v1/demo", async (_request, reply) => {
    const found = await entry(pool);
    reply.header("access-control-allow-origin", "*");
    if (!found) return { available: false };
    return {
      available: true,
      desks: found.desks,
      help_center_url: found.contact_id ? `${config.portalScheme}://${customerPortalHost(found.slug, config.portalBaseDomain)}` : null,
    };
  });

  /**
   * Whether this browser is signed in to a workspace of its own, and which.
   * For the marketing site's header, so it can say "Open your desk" to someone
   * who already has one. Only that site may read the answer, it is given
   * nothing else, and a visitor to the demo counts as not signed in.
   */
  app.get("/v1/session", async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && config.landingOrigins.includes(origin)) {
      reply.header("access-control-allow-origin", origin).header("access-control-allow-credentials", "true").header("vary", "Origin");
    }
    reply.header("cache-control", "no-store");
    const token = request.cookies[STAFF_COOKIE];
    if (!token) return { signed_in: false };
    const session = await pool.query<{ workspace_id: string; membership_id: string }>(
      "SELECT workspace_id, membership_id FROM staff_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()",
      [hashToken(token)],
    );
    const row = session.rows[0];
    if (!row) return { signed_in: false };
    const found = await withWorkspace(
      pool,
      row.workspace_id,
      (tx) =>
        tx.query<{ name: string }>(
          `SELECT w.name FROM workspaces w JOIN staff_memberships m ON m.workspace_id = w.id
            WHERE m.id = $1 AND m.deactivated_at IS NULL AND NOT m.demo_visitor`,
          [row.membership_id],
        ),
      { unscoped: true },
    );
    return found.rows[0] ? { signed_in: true, workspace: found.rows[0].name } : { signed_in: false };
  });

  /** Signs the visitor in to the demo's desk. */
  app.post("/v1/demo/session", limited, async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && !trustedDeskOrigin(origin, config.webOrigin)) throw new DomainError(403, "forbidden_origin", "Requests from this origin are not allowed.");
    const found = await entry(pool);
    if (!found) throw noDemo();
    const session = await createStaffSession(
      pool,
      { staffUserId: found.staff_user_id, workspaceId: found.workspace_id, membershipId: found.membership_id },
      DEMO_SESSION_HOURS,
    );
    reply.setCookie(STAFF_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires: session.expiresAt });
    return reply.code(200).send({ desks: found.desks });
  });

  /** Signs the visitor in to the demo's help center, as its sample customer. Asked on the help center's own address. */
  app.post("/v1/portal/demo-session", { preHandler: requirePortal(pool, config), config: { rateLimit: { max: config.rateLimits.portalSignIn, timeWindow: "1 minute" } } }, async (request, reply) => {
    const portal = request.portal!;
    const found = await entry(pool);
    if (!found || found.workspace_id !== portal.workspaceId || portal.desk !== "customer" || !found.contact_id) throw noDemo();
    const token = await withWorkspace(pool, portal.workspaceId, (tx) => mintPortalLoginToken(tx, portal.workspaceId, found.contact_id!, 1));
    const session = await exchangeLoginToken(pool, portal.workspaceId, token);
    // Shown inside another site's page (the demo page's own viewer), a cookie would be refused:
    // the page keeps the token itself, as the widget does.
    if ((request.body as { embedded?: unknown } | null)?.embedded === true) {
      const expiresAt = await markSessionEmbedded(pool, portal.workspaceId, session.token);
      return reply.code(200).header("cache-control", "no-store").send({ session_token: session.token, expires_at: expiresAt });
    }
    const expires = new Date(Math.min(session.expiresAt.getTime(), Date.now() + DEMO_SESSION_HOURS * 3600_000));
    reply.setCookie(PORTAL_COOKIE, session.token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires });
    return reply.code(204).send();
  });
}
