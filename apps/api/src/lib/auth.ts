import { trustedDeskOrigin } from "./deskOrigin.ts";
import { permissionsFor, type Permission } from "./permissions.ts";
import { requestScope, type Desk, type RequestScope } from "@logaxp/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  enqueueJob,
  JOBS,
  withTransaction,
  withWorkspace,
  type Pool,
  type SendStaffSignInLinkPayload,
  type Tx,
} from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError, unauthorized } from "./errors.ts";
import { OPEN_WHEN_PAUSED, workspacePaused } from "./plan.ts";
import { hashPassword, hashToken, randomToken, verifyPassword } from "./secrets.ts";

// Authentication establishes the workspace. Nothing downstream ever takes a
// workspace ID from a request body, path or query string.

export const STAFF_COOKIE = "lxp_staff";
const STAFF_SESSION_HOURS = 12;
/** A token for a native app, sent as `Authorization: Bearer lxp_st_...` instead of a cookie. */
export const APP_TOKEN_PREFIX = "lxp_st_";
/** An app stays signed in for a month: a phone is a personal device, and signing in again on it is a chore. */
export const APP_SESSION_DAYS = 30;
/** Whether a session is a browser's (a cookie) or a native app's (a bearer token). */
export type SessionKind = "browser" | "app";

export interface StaffContext {
  workspaceId: string;
  membershipId: string;
  staffUserId: string;
  role: "admin" | "agent";
  /** "Administrator", "Agent", or the name of their custom role. */
  roleName: string;
  /** What they may do. Read afresh on every request, so a changed role applies at once. */
  permissions: Permission[];
  displayName: string;
  /** The desks this person has been given. */
  desks: Desk[];
  /** The desk this request is working in. */
  desk: Desk;
  /** True for the public demo's visitor: someone with no account, who may look and not touch. */
  demoVisitor: boolean;
  /** True for the platform's support team looking inside, with the workspace's permission: read-only, for a set time. */
  supportVisitor: boolean;
  /** The workspace has been suspended by the platform. Nobody on its team can use it. */
  suspended: boolean;
  /** The hash of the session this request came with, cookie or bearer token. */
  sessionTokenHash: string;
}

export interface ApiClientContext {
  workspaceId: string;
  credentialId: string;
  applicationId: string;
  environmentId: string;
}

declare module "fastify" {
  interface FastifyRequest {
    staff?: StaffContext;
    apiClient?: ApiClientContext;
  }
}

// Verifying against this when the account does not exist keeps response time
// from revealing which email addresses are registered.
const dummyHash = hashPassword(randomToken());

/** Starts a staff session and returns its token. Takes a pool, or a transaction to be part of. */
export async function createStaffSession(
  db: Pool | Tx,
  account: { staffUserId: string; workspaceId: string; membershipId: string },
  hours = STAFF_SESSION_HOURS,
  kind: SessionKind = "browser",
): Promise<{ token: string; expiresAt: Date }> {
  const token = (kind === "app" ? APP_TOKEN_PREFIX : "") + randomToken();
  const expiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
  await db.query(
    `INSERT INTO staff_sessions (token_hash, staff_user_id, workspace_id, membership_id, expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [hashToken(token), account.staffUserId, account.workspaceId, account.membershipId, expiresAt],
  );
  return { token, expiresAt };
}

interface Membership {
  workspace_id: string;
  workspace_slug: string;
  workspace_name: string;
  membership_id: string;
}

/** Signed in, or proved who they are and must now say which of their workspaces they want. */
export type SignInResult =
  | { session: { token: string; expiresAt: Date } }
  | { workspaces: { slug: string; name: string }[] };

const wrongCredentials = () => unauthorized("That email and password do not match.");

/**
 * Finishes a sign-in once the person has proved who they are. With one
 * workspace they go straight in; with several they are asked to choose, and
 * only now learn which workspaces those are.
 */
async function enter(pool: Pool, staffUserId: string, workspace: string | undefined, kind: SessionKind = "browser"): Promise<SignInResult | null> {
  const { rows } = await pool.query<Membership>("SELECT * FROM staff_memberships_for_user($1)", [staffUserId]);
  if (rows.length === 0) return null;

  const chosen = workspace ? rows.find((row) => row.workspace_slug === workspace.toLowerCase()) : rows.length === 1 ? rows[0] : undefined;
  if (!chosen) {
    // A workspace was named but is not one of theirs: say nothing about which exist.
    if (workspace) return null;
    return { workspaces: rows.map((row) => ({ slug: row.workspace_slug, name: row.workspace_name })) };
  }

  const required = await withWorkspace(
    pool,
    chosen.workspace_id,
    (tx) =>
      tx.query(
        `SELECT 1 FROM sso_connections c JOIN staff_memberships m ON m.workspace_id = c.workspace_id
          WHERE c.enabled AND c.enforced AND m.id = $1 AND m.role <> 'admin'`,
        [chosen.membership_id],
      ),
    { unscoped: true },
  );
  if (required.rows.length > 0) {
    throw new DomainError(403, "sso_required", "This workspace signs in with single sign-on. Go back and choose single sign-on.");
  }

  const session = await createStaffSession(
    pool,
    { staffUserId, workspaceId: chosen.workspace_id, membershipId: chosen.membership_id },
    kind === "app" ? APP_SESSION_DAYS * 24 : STAFF_SESSION_HOURS,
    kind,
  );
  await withWorkspace(pool, chosen.workspace_id, (tx) =>
    tx.query(
      `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data)
       VALUES ($1, 'staff', $2, 'staff.signed_in', $3)`,
      [chosen.workspace_id, chosen.membership_id, JSON.stringify(kind === "app" ? { via: "app" } : {})],
    ),
  );
  return { session };
}

/** Sign in with email and password. The workspace is optional: it is worked out when there is only one. */
export async function signInStaff(
  pool: Pool,
  input: { workspace?: string | undefined; email: string; password: string },
  kind: SessionKind = "browser",
): Promise<SignInResult> {
  const { rows } = await pool.query<{ staff_user_id: string; password_hash: string }>(
    "SELECT * FROM staff_account_by_email($1)",
    [input.email],
  );
  const account = rows[0];
  const valid = await verifyPassword(input.password, account?.password_hash ?? (await dummyHash));
  if (!account || !valid) throw wrongCredentials();

  const result = await enter(pool, account.staff_user_id, input.workspace, kind);
  if (!result) throw wrongCredentials();
  return result;
}

/** Queues a sign-in link for this address. Says nothing about whether the address has an account. */
export async function requestStaffSignInLink(pool: Pool, email: string): Promise<void> {
  await withTransaction(pool, (tx) => enqueueJob(tx, JOBS.sendStaffSignInLink, { email } satisfies SendStaffSignInLinkPayload));
}

/** Sign in with a link from an email. The link is used up only when a session actually starts. */
export async function signInWithLink(
  pool: Pool,
  input: { token: string; workspace?: string | undefined },
  kind: SessionKind = "browser",
): Promise<SignInResult> {
  const expired = () => unauthorized("This sign-in link has expired or was already used.");
  const tokenHash = hashToken(input.token);
  const found = await pool.query<{ staff_user_id: string }>(
    "SELECT staff_user_id FROM staff_login_tokens WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()",
    [tokenHash],
  );
  const staffUserId = found.rows[0]?.staff_user_id;
  if (!staffUserId) throw expired();

  // Choosing between workspaces does not spend the link; entering one does.
  const { rows } = await pool.query<Membership>("SELECT * FROM staff_memberships_for_user($1)", [staffUserId]);
  const needsChoice = rows.length > 1 && !input.workspace;
  if (!needsChoice) {
    const spent = await pool.query(
      "UPDATE staff_login_tokens SET used_at = now() WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now()",
      [tokenHash],
    );
    if (spent.rowCount === 0) throw expired();
  }
  const result = await enter(pool, staffUserId, input.workspace, kind);
  if (!result) throw expired();
  // Coming in by a link sent to their email proves who they are: for a while they may choose a new password without the old one.
  if ("session" in result) await pool.query("UPDATE staff_sessions SET by_link = true WHERE token_hash = $1", [hashToken(result.session.token)]);
  return result;
}

export async function signOutStaff(pool: Pool, token: string): Promise<void> {
  await pool.query("UPDATE staff_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [
    hashToken(token),
  ]);
}

async function loadStaffContext(pool: Pool, token: string): Promise<StaffContext | null> {
  const session = await pool.query<{ workspace_id: string; membership_id: string; staff_user_id: string }>(
    `SELECT workspace_id, membership_id, staff_user_id
       FROM staff_sessions
      WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [hashToken(token)],
  );
  const row = session.rows[0];
  if (!row) return null;

  // Re-read the membership on every request so deactivation takes effect at once.
  const membership = await withWorkspace(pool, row.workspace_id, (tx) =>
    tx.query<{ role: "admin" | "agent"; display_name: string; desks: Desk[]; custom: string[] | null; custom_name: string | null; demo_visitor: boolean; support_visitor: boolean; suspended: boolean }>(
      // The support membership is never an active member of the team: only a support session reaches it.
      `SELECT m.role, m.display_name, m.desks, r.permissions AS custom, r.name AS custom_name, m.demo_visitor, m.support_visitor,
              workspace_is_suspended(m.workspace_id) AS suspended
         FROM staff_memberships m LEFT JOIN roles r ON r.id = m.custom_role_id
        WHERE m.id = $1 AND (m.deactivated_at IS NULL OR m.support_visitor)`,
      [row.membership_id],
    ),
  );
  const member = membership.rows[0];
  if (!member) return null;

  return {
    workspaceId: row.workspace_id,
    membershipId: row.membership_id,
    staffUserId: row.staff_user_id,
    role: member.role,
    roleName: member.role === "admin" ? "Administrator" : (member.custom_name ?? "Agent"),
    permissions: permissionsFor(member.role, member.role === "admin" ? null : member.custom),
    displayName: member.display_name,
    desks: member.desks,
    desk: "customer",
    demoVisitor: member.demo_visitor,
    supportVisitor: member.support_visitor,
    suspended: member.suspended,
    sessionTokenHash: hashToken(token),
  };
}

/** The session a request carries: the browser's cookie, or an app's bearer token. */
export function sessionToken(request: FastifyRequest): string | null {
  const cookie = request.cookies[STAFF_COOKIE];
  if (cookie) return cookie;
  const header = request.headers.authorization;
  return header?.startsWith(`Bearer ${APP_TOKEN_PREFIX}`) ? header.slice("Bearer ".length).trim() : null;
}

/** The writes a demo visitor's browser makes on its own, which change nothing anyone else sees. */
const OPEN_TO_DEMO_VISITOR = new Set(["/v1/agent/tickets/:id/presence"]);

/** Guards agent-desk routes. Also rejects state-changing requests from another origin. */
export function requireStaff(pool: Pool, config: Config) {
  const admit = async (request: FastifyRequest): Promise<RequestScope> => {
    const origin = request.headers.origin;
    if (request.method !== "GET" && origin && !trustedDeskOrigin(origin, config.webOrigin)) {
      throw new DomainError(403, "forbidden_origin", "Requests from this origin are not allowed.");
    }
    // A browser sends its cookie; a native app sends its token as a bearer header, which no other site can make it send.
    const token = sessionToken(request);
    const staff = token ? await loadStaffContext(pool, token) : null;
    if (!staff) throw unauthorized();
    request.staff = staff;

    // A suspended workspace is closed to its team. Support, if the workspace allowed it before, can still look.
    if (staff.suspended && !staff.supportVisitor) {
      throw new DomainError(403, "workspace_suspended", "This workspace has been suspended. Nothing has been deleted. Contact support to find out why and what to do next.");
    }
    // Support looks and changes nothing, whatever the route.
    if (staff.supportVisitor && request.method !== "GET" && !OPEN_TO_DEMO_VISITOR.has(request.routeOptions.url ?? "")) {
      throw new DomainError(403, "support_read_only", "Support access is read-only. Nothing can be changed through it.");
    }

    // The demo's visitor is anyone at all. They can read what an agent reads and change nothing,
    // whatever the route: this is the one place every staff route passes through.
    if (staff.demoVisitor && request.method !== "GET" && !OPEN_TO_DEMO_VISITOR.has(request.routeOptions.url ?? "")) {
      throw new DomainError(403, "demo_read_only", "This is the demo, so nothing is saved. Start a free workspace to try it for real.");
    }

    // A workspace with no plan can be read but not worked in. See lib/plan.ts.
    if (request.method !== "GET" && !OPEN_WHEN_PAUSED.has(request.routeOptions.url ?? "")) {
      if (await withWorkspace(pool, staff.workspaceId, (tx) => workspacePaused(tx))) {
        throw new DomainError(
          402,
          "plan_required",
          staff.role === "admin"
            ? "This workspace has no plan, so the desk is paused. Choose a plan under Settings, Billing to carry on."
            : "This workspace has no plan, so the desk is paused. Ask an administrator to choose a plan.",
        );
      }
    }

    // Which desk they are working in. It must be one they have been given.
    const asked = request.headers["x-desk"] ?? (request.query as { desk?: unknown } | undefined)?.desk;
    if (asked !== undefined && !(typeof asked === "string" && (staff.desks as string[]).includes(asked))) {
      throw new DomainError(403, "desk_not_allowed", "You do not have access to that desk.");
    }
    const desk = (asked as Desk | undefined) ?? (staff.desks.includes("customer") ? "customer" : (staff.desks[0] ?? "customer"));
    staff.desk = desk;
    return { workspaceId: staff.workspaceId, membershipId: staff.membershipId, desk };
  };

  // Everything after this guard, the route's own handler included, runs inside
  // the scope, so every database transaction it opens is confined to this
  // person and this desk.
  return (request: FastifyRequest, _reply: FastifyReply, done: (error?: Error) => void): void => {
    admit(request).then((scope) => requestScope.run(scope, done), done);
  };
}

/** Guards the server API. The key alone determines workspace, application and environment. */
export function requireApiKey(pool: Pool) {
  const admit = async (request: FastifyRequest): Promise<RequestScope> => {
    const header = request.headers.authorization;
    const key = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (!key) throw unauthorized("Send the API key as a Bearer token.");

    const { rows } = await pool.query<{
      workspace_id: string;
      credential_id: string;
      application_id: string;
      environment_id: string;
    }>("SELECT * FROM resolve_api_key($1)", [hashToken(key)]);
    const credential = rows[0];
    if (!credential) throw unauthorized("The API key is not valid.");
    if ((await pool.query<{ suspended: boolean }>("SELECT workspace_is_suspended($1) AS suspended", [credential.workspace_id])).rows[0]?.suspended) {
      throw new DomainError(403, "workspace_suspended", "This workspace has been suspended. Nothing new is accepted.");
    }

    request.apiClient = {
      workspaceId: credential.workspace_id,
      credentialId: credential.credential_id,
      applicationId: credential.application_id,
      environmentId: credential.environment_id,
    };
    // A connected application is one of the company's customer-facing systems.
    // Whatever key it holds, the employee desk does not exist for it.
    return { workspaceId: credential.workspace_id, desk: "customer" };
  };

  return (request: FastifyRequest, _reply: FastifyReply, done: (error?: Error) => void): void => {
    admit(request).then((scope) => requestScope.run(scope, done), done);
  };
}
