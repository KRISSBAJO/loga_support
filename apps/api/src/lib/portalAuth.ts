import type { FastifyReply, FastifyRequest } from "fastify";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { z } from "zod";
import { requestScope, withWorkspace, type Desk, type Pool, type RequestScope, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { recordIntegrationFailure, recordIntegrationSuccess } from "../services/integration.ts";
import { resolveContact, validateContext, type ContextValue } from "../services/tickets.ts";
import { DomainError, unauthorized } from "./errors.ts";
import { decryptSecret, hashToken, randomToken } from "./secrets.ts";

// Customer authentication for the hosted portal.
//
// The workspace comes from the hostname the portal is served on, never from
// anything the browser chooses to send. That is the address the workspace was
// given, or a domain of its own that it has shown is theirs. The session cookie is host-only, so a
// cookie issued on one workspace's portal is never sent to another's, and the
// session row is found under row-level security for that workspace.

export const PORTAL_COOKIE = "lxp_portal";
const PORTAL_SESSION_DAYS = 14;
/** Spec 4.2: an identity token lives at most five minutes. */
const MAX_IDENTITY_TOKEN_SECONDS = 5 * 60;
const CLOCK_TOLERANCE_SECONDS = 30;

export interface PortalWorkspace {
  workspaceId: string;
  slug: string;
  /** Which of the workspace's two front doors this is. */
  desk: Desk;
}

export interface CustomerContext {
  workspaceId: string;
  sessionId: string;
  contactId: string;
  applicationId: string;
  environmentId: string;
  /** Present when the customer signed in through an email link. */
  verifiedEmail: string | null;
  /** True when this is the help center shown inside another site's page (the widget). */
  embedded: boolean;
  /** On the employee portal: who this is in the company. Null on the customer help center. */
  employeeId: string | null;
}

declare module "fastify" {
  interface FastifyRequest {
    portal?: PortalWorkspace;
    customer?: CustomerContext;
  }
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

export function portalSlugFromHost(host: string | undefined, portalBaseDomain: string): string | null {
  if (!host) return null;
  const suffix = `.${portalBaseDomain.toLowerCase()}`;
  const lower = host.toLowerCase();
  if (!lower.endsWith(suffix)) return null;
  const slug = lower.slice(0, -suffix.length);
  return SLUG_PATTERN.test(slug) ? slug : null;
}

/** Resolves the workspace from the portal hostname and rejects cross-origin writes. */
export function requirePortal(pool: Pool, config: Config) {
  const admit = async (request: FastifyRequest): Promise<RequestScope> => {
    // The hostname says which workspace and which desk: the customer help
    // center and the employee portal live on different names.
    const customerSlug = portalSlugFromHost(request.headers.host, config.portalBaseDomain);
    let slug = customerSlug ?? portalSlugFromHost(request.headers.host, config.employeePortalBaseDomain);
    let workspaceId: string | null | undefined;
    if (slug) {
      workspaceId = (await pool.query<{ id: string | null }>("SELECT resolve_workspace_by_slug($1) AS id", [slug])).rows[0]?.id;
    } else if (request.headers.host) {
      // Not one of our own names: a workspace's own domain, if it has shown it is theirs.
      // A custom domain is always the customer help center.
      const hostname = request.headers.host.toLowerCase().replace(/:\d+$/, "");
      const own = hostname.length <= 253 ? (await pool.query<{ workspace_id: string; slug: string }>("SELECT * FROM resolve_workspace_by_domain($1)", [hostname])).rows[0] : undefined;
      workspaceId = own?.workspace_id;
      slug = own?.slug ?? null;
    }
    const desk: Desk = customerSlug || !portalSlugFromHost(request.headers.host, config.employeePortalBaseDomain) ? "customer" : "employee";
    if (!slug || !workspaceId) throw new DomainError(404, "portal_not_found", "This help center does not exist.");
    if (desk === "employee") {
      const enabled = await withWorkspace(pool, workspaceId, (tx) => tx.query<{ on: boolean }>("SELECT employee_desk AS on FROM workspaces"));
      if (!enabled.rows[0]?.on) throw new DomainError(404, "portal_not_found", "This help center does not exist.");
    }

    const origin = request.headers.origin;
    if (request.method !== "GET" && origin) {
      let originHost: string | null = null;
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = null;
      }
      if (originHost !== request.headers.host) {
        throw new DomainError(403, "forbidden_origin", "Requests from this origin are not allowed.");
      }
    }
    request.portal = { workspaceId, slug, desk };
    return { workspaceId, desk };
  };

  // Everything after this guard runs confined to this workspace's desk: a
  // session, a request or a message from the other desk does not exist for it.
  return (request: FastifyRequest, _reply: FastifyReply, done: (error?: Error) => void): void => {
    admit(request).then((scope) => requestScope.run(scope, done), done);
  };
}

/** Runs after requirePortal. */
export function requireCustomer(pool: Pool) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const portal = request.portal!;
    const token = portalSessionToken(request);
    if (!token) throw unauthorized();

    // The demo's help center is open to anyone, so nobody writes in it.
    if (request.method !== "GET" && request.routeOptions.url !== "/v1/portal/session") {
      const demo = await withWorkspace(pool, portal.workspaceId, (tx) => tx.query<{ demo: boolean }>("SELECT workspace_is_demo() AS demo"));
      if (demo.rows[0]?.demo) {
        throw new DomainError(403, "demo_read_only", "This is the demo, so nothing is saved. Start a free workspace to try it for real.");
      }
    }

    const session = await withWorkspace(pool, portal.workspaceId, (tx) =>
      tx.query<{
        id: string;
        contact_id: string;
        application_id: string;
        environment_id: string;
        verified_email: string | null;
        embedded: boolean;
        employee_id: string | null;
      }>(
        `SELECT s.id, s.contact_id, s.application_id, s.environment_id, s.verified_email, s.embedded,
                (SELECT e.id FROM employees e WHERE e.contact_id = s.contact_id AND e.deactivated_at IS NULL) AS employee_id
           FROM portal_sessions s
           JOIN contacts c ON c.workspace_id = s.workspace_id AND c.id = s.contact_id
          WHERE s.token_hash = $1
            AND s.revoked_at IS NULL
            AND s.expires_at > now()
            AND c.erased_at IS NULL`,
        [hashToken(token)],
      ),
    );
    const row = session.rows[0];
    if (!row) throw unauthorized();
    // The employee portal is for people the company has listed as employees, and nobody else.
    if (portal.desk === "employee" && !row.employee_id) throw unauthorized();

    request.customer = {
      workspaceId: portal.workspaceId,
      sessionId: row.id,
      contactId: row.contact_id,
      applicationId: row.application_id,
      environmentId: row.environment_id,
      verifiedEmail: row.verified_email,
      embedded: row.embedded,
      employeeId: portal.desk === "employee" ? row.employee_id : null,
    };
  };
}

/** How long a session lasts when the help center is embedded in another site's page. */
export const EMBEDDED_SESSION_HOURS = 12;

/**
 * The session token a request carries. The embedded help center cannot use a
 * cookie inside another site's page, so it sends the token in a header; the
 * full help center uses its host-only cookie.
 */
export function portalSessionToken(request: FastifyRequest): string | undefined {
  const header = request.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice("Bearer ".length).trim() || undefined;
  return request.cookies[PORTAL_COOKIE];
}

/** Marks a session just created as an embedded one and shortens it. Returns when it now ends. */
export async function markSessionEmbedded(pool: Pool, workspaceId: string, token: string): Promise<Date> {
  const { rows } = await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ expires_at: Date }>(
      `UPDATE portal_sessions
          SET embedded = true, expires_at = LEAST(expires_at, now() + make_interval(hours => $2))
        WHERE token_hash = $1
    RETURNING expires_at`,
      [hashToken(token), EMBEDDED_SESSION_HOURS],
    ),
  );
  return rows[0]!.expires_at;
}

interface NewSession {
  workspaceId: string;
  contactId: string;
  applicationId: string;
  environmentId: string;
  verifiedEmail?: string | null;
  pendingContext?: Record<string, ContextValue> | null;
  pendingContextCapturedAt?: Date | null;
}

async function createSession(tx: Tx, input: NewSession): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + PORTAL_SESSION_DAYS * 24 * 60 * 60 * 1000);
  const hasContext = input.pendingContext && Object.keys(input.pendingContext).length > 0;
  await tx.query(
    `INSERT INTO portal_sessions
       (workspace_id, contact_id, application_id, environment_id, token_hash, expires_at,
        verified_email, pending_context, pending_context_captured_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      input.workspaceId,
      input.contactId,
      input.applicationId,
      input.environmentId,
      hashToken(token),
      expiresAt,
      input.verifiedEmail ?? null,
      hasContext ? JSON.stringify(input.pendingContext) : null,
      hasContext ? (input.pendingContextCapturedAt ?? new Date()) : null,
    ],
  );
  return { token, expiresAt };
}

const identityClaims = z.object({
  sub: z.string().min(1).max(255),
  jti: z.string().min(8).max(255),
  exp: z.number().int(),
  iat: z.number().int().optional(),
  email: z.email().max(320).optional(),
  name: z.string().min(1).max(200).optional(),
  context: z.record(z.string(), z.union([z.string().max(2_000), z.number(), z.boolean()])).optional(),
});

const invalidToken = (reason: string) => new DomainError(401, "invalid_identity_token", reason);

/**
 * Exchanges an identity token, signed by the company's backend, for a portal
 * session. The token's context is verified by the signature, checked against
 * the application's declared fields, and held on the session until the
 * customer submits a request.
 */
export async function exchangeIdentityToken(
  pool: Pool,
  config: Config,
  workspaceId: string,
  token: string,
): Promise<{ token: string; expiresAt: Date }> {
  let keyId: string;
  try {
    const header = decodeProtectedHeader(token);
    if (header.alg !== "HS256" || typeof header.kid !== "string") throw new Error("unsupported");
    keyId = header.kid;
  } catch {
    throw invalidToken("The token is malformed, or is not an HS256 token with a key ID.");
  }

  // Only this workspace's signing keys are visible here, so a token signed
  // for another workspace cannot be accepted.
  const credential = await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ id: string; application_id: string; environment_id: string; secret_ciphertext: string }>(
      `SELECT id, application_id, environment_id, secret_ciphertext
         FROM app_credentials
        WHERE kind = 'signing_secret' AND key_id = $1 AND revoked_at IS NULL`,
      [keyId],
    ),
  );
  const key = credential.rows[0];
  if (!key) throw invalidToken("The token's signing key is not recognised.");

  // The key tells us which application and environment sent this, so the
  // outcome can be shown on that application's settings screen.
  const source = { workspaceId, applicationId: key.application_id, environmentId: key.environment_id };

  return withWorkspace(pool, workspaceId, async (tx) => {

    let claims: z.infer<typeof identityClaims>;
    try {
      const secret = new TextEncoder().encode(decryptSecret(key.secret_ciphertext, config.secretsKey));
      const verified = await jwtVerify(token, secret, {
        algorithms: ["HS256"],
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ["sub", "exp", "jti"],
      });
      claims = identityClaims.parse(verified.payload);
    } catch {
      throw invalidToken("The token's signature, expiry or claims are not valid.");
    }
    const lifetime = claims.exp - Math.floor(Date.now() / 1000);
    if (lifetime > MAX_IDENTITY_TOKEN_SECONDS + CLOCK_TOLERANCE_SECONDS) {
      throw invalidToken("The token expires too far in the future. Identity tokens live at most five minutes.");
    }

    const context = claims.context ?? {};
    await validateContext(tx, key.application_id, context);

    const firstUse = await tx.query(
      `INSERT INTO used_identity_tokens (workspace_id, jti, expires_at)
       VALUES ($1, $2, to_timestamp($3))
       ON CONFLICT DO NOTHING`,
      [workspaceId, claims.jti, claims.exp + CLOCK_TOLERANCE_SECONDS],
    );
    if (firstUse.rowCount === 0) throw invalidToken("This token has already been used.");

    const contactId = await resolveContact(tx, workspaceId, key.application_id, {
      externalUserId: claims.sub,
      email: claims.email,
      name: claims.name,
    });
    await tx.query("UPDATE app_credentials SET last_used_at = now() WHERE id = $1", [key.id]);
    await recordIntegrationSuccess(tx, source, "identity_token_exchanged");
    return createSession(tx, {
      workspaceId,
      contactId,
      applicationId: key.application_id,
      environmentId: key.environment_id,
      pendingContext: context,
      pendingContextCapturedAt: claims.iat ? new Date(claims.iat * 1000) : new Date(),
    });
  }).catch(async (error: unknown) => {
    await recordIntegrationFailure(pool, source, "identity_token_exchanged", error);
    throw error;
  });
}

/** Exchanges a one-time link from an email for a session. */
export async function exchangeLoginToken(
  pool: Pool,
  workspaceId: string,
  token: string,
): Promise<{ token: string; expiresAt: Date }> {
  return withWorkspace(pool, workspaceId, async (tx) => {
    const used = await tx.query<{ contact_id: string }>(
      `UPDATE portal_login_tokens
          SET used_at = now()
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()
        RETURNING contact_id`,
      [hashToken(token)],
    );
    const contactId = used.rows[0]?.contact_id;
    if (!contactId) {
      throw new DomainError(401, "sign_in_link_expired", "This sign-in link has expired or was already used.");
    }

    // New requests from this session are filed under the application and
    // environment the customer last used.
    const origin = await tx.query<{ email: string | null; application_id: string; environment_id: string }>(
      `SELECT c.email, i.application_id,
              COALESCE(
                (SELECT t.environment_id FROM tickets t
                  WHERE t.workspace_id = c.workspace_id AND t.contact_id = c.id
                  ORDER BY t.created_at DESC LIMIT 1),
                (SELECT e.id FROM environments e
                  WHERE e.workspace_id = c.workspace_id AND e.application_id = i.application_id
                  ORDER BY (e.name = 'production') DESC LIMIT 1)
              ) AS environment_id
         FROM contacts c
         JOIN contact_identities i ON i.workspace_id = c.workspace_id AND i.contact_id = c.id
        WHERE c.id = $1 AND c.erased_at IS NULL
          AND EXISTS (SELECT 1 FROM employees e WHERE e.contact_id = c.id AND e.deactivated_at IS NULL)
              = (current_desk() IS NOT DISTINCT FROM 'employee')
        ORDER BY i.created_at DESC
        LIMIT 1`,
      [contactId],
    );
    const contact = origin.rows[0];
    if (!contact) throw unauthorized();

    return createSession(tx, {
      workspaceId,
      contactId,
      applicationId: contact.application_id,
      environmentId: contact.environment_id,
      verifiedEmail: contact.email,
    });
  });
}

export async function revokePortalSession(pool: Pool, workspaceId: string, token: string): Promise<void> {
  await withWorkspace(pool, workspaceId, (tx) =>
    tx.query("UPDATE portal_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [
      hashToken(token),
    ]),
  );
}
