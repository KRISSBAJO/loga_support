import { timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError, notFound, unauthorized } from "./errors.ts";
import { decryptSecret, hashPassword, hashToken, randomToken, verifyPassword } from "./secrets.ts";
import { verifyTotp } from "./totp.ts";
import { trustedDeskOrigin } from "./deskOrigin.ts";

// Who an operator is, and what they may do.
//
// An operator is a named person with a role. The platform key still opens the
// console, as nobody in particular with every right: it is how the first
// operator is made, and the way back in if every account is lost. What is done
// with it is recorded as done with the key.

export const OPS_COOKIE = "lxp_ops";
const SESSION_HOURS = 8;

export const OPERATOR_ROLES = ["owner", "admin", "support", "finance", "readonly"] as const;
export type OperatorRole = (typeof OPERATOR_ROLES)[number];

export const OPERATOR_PERMISSIONS = [
  { id: "ops.act", label: "Retry jobs and resend emails" },
  { id: "workspaces.manage", label: "Suspend, reinstate, flag and note workspaces" },
  { id: "billing.manage", label: "Extend trials" },
  { id: "money.view", label: "See subscriptions and revenue" },
  { id: "people.manage", label: "End a person's sessions" },
  { id: "support.access", label: "Look inside a workspace that has allowed it" },
  { id: "operators.manage", label: "Add, change and remove operators" },
] as const;
export type OperatorPermission = (typeof OPERATOR_PERMISSIONS)[number]["id"];

const GRANTS: Record<OperatorRole, OperatorPermission[]> = {
  owner: OPERATOR_PERMISSIONS.map((permission) => permission.id),
  admin: ["ops.act", "workspaces.manage", "billing.manage", "money.view", "people.manage", "support.access"],
  support: ["ops.act", "people.manage", "support.access"],
  finance: ["billing.manage", "money.view"],
  readonly: [],
};
export const permissionsOf = (role: OperatorRole): OperatorPermission[] => GRANTS[role];

export interface OperatorContext {
  sessionId: string;
  /** Null for a session opened with the platform key. */
  id: string | null;
  name: string;
  role: OperatorRole;
  permissions: OperatorPermission[];
}

declare module "fastify" {
  interface FastifyRequest {
    operator?: OperatorContext;
    operatorSessionId?: string;
  }
}

export interface AuditDetails {
  workspaceId?: string | undefined;
  target?: string | undefined;
  data?: object | undefined;
}

export function operatorAccess(pool: Pool, config: Config) {
  const key = config.operatorAccessKey;

  const requireOperator = async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    // With no operator key configured the console does not exist.
    if (!key) throw notFound("Page");
    const origin = request.headers.origin;
    if (request.method !== "GET" && origin && !trustedDeskOrigin(origin, config.webOrigin)) {
      throw new DomainError(403, "forbidden_origin", "Requests from this origin are not allowed.");
    }
    const token = request.cookies[OPS_COOKIE];
    const found = token
      ? await pool.query<{ id: string; operator_id: string | null; display_name: string | null; role: OperatorRole | null; disabled: boolean | null }>(
          `SELECT s.id, s.operator_id, o.display_name, o.role, o.disabled_at IS NOT NULL AS disabled
             FROM operator_sessions s LEFT JOIN operators o ON o.id = s.operator_id
            WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
          [hashToken(token)],
        )
      : null;
    const session = found?.rows[0];
    // A disabled operator's open sessions stop at once.
    if (!session || session.disabled) throw unauthorized();
    const role: OperatorRole = session.operator_id ? session.role! : "owner";
    request.operatorSessionId = session.id;
    request.operator = { sessionId: session.id, id: session.operator_id, name: session.operator_id ? session.display_name! : "Platform key", role, permissions: permissionsOf(role) };
  };

  /** Guards a route: signed in as an operator, and allowed this. */
  const allow = (permission?: OperatorPermission) => ({
    preHandler: async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      await requireOperator(request, reply);
      if (permission && !request.operator!.permissions.includes(permission)) {
        throw new DomainError(403, "operator_role", "Your operator role does not allow this.");
      }
    },
  });

  const audit = (request: FastifyRequest, action: string, details: AuditDetails = {}) =>
    pool.query("INSERT INTO operator_audit (session_id, action, workspace_id, target, data) VALUES ($1, $2, $3, $4, $5)", [
      request.operator!.sessionId,
      action,
      details.workspaceId ?? null,
      details.target ?? null,
      JSON.stringify(details.data ?? {}),
    ]);

  async function open(reply: FastifyReply, operatorId: string | null): Promise<void> {
    const token = randomToken();
    const expiresAt = new Date(Date.now() + SESSION_HOURS * 60 * 60 * 1000);
    const created = await pool.query<{ id: string }>("INSERT INTO operator_sessions (token_hash, expires_at, operator_id) VALUES ($1, $2, $3) RETURNING id", [hashToken(token), expiresAt, operatorId]);
    await pool.query("INSERT INTO operator_audit (session_id, action, data) VALUES ($1, 'operator.signed_in', $2)", [created.rows[0]!.id, JSON.stringify({ with: operatorId ? "account" : "platform key" })]);
    if (operatorId) await pool.query("UPDATE operators SET last_sign_in_at = now() WHERE id = $1", [operatorId]);
    reply.setCookie(OPS_COOKIE, token, { httpOnly: true, sameSite: "strict", secure: config.production, path: "/", expires: expiresAt });
  }

  // Checked when the account does not exist, so the time taken does not say which emails are operators.
  const dummy = hashPassword(randomToken());

  /** Signs in with the platform key, or with an operator's own email and password. */
  async function signIn(reply: FastifyReply, given: { key?: string | undefined; email?: string | undefined; password?: string | undefined; code?: string | undefined }): Promise<void> {
    if (!key) throw notFound("Page");
    if (given.key !== undefined) {
      const a = Buffer.from(given.key);
      const b = Buffer.from(key);
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw unauthorized("That operator key is not correct.");
      return open(reply, null);
    }
    const found = await pool.query<{ id: string; password_hash: string; totp: string | null; last_step: string | null; recovery: string[] }>(
      `SELECT id, password_hash, CASE WHEN totp_enabled_at IS NOT NULL THEN totp_secret_ciphertext END AS totp, totp_last_step::text AS last_step, recovery_code_hashes AS recovery
         FROM operators WHERE email = $1 AND disabled_at IS NULL`,
      [given.email ?? ""],
    );
    const operator = found.rows[0];
    const right = await verifyPassword(given.password ?? "", operator?.password_hash ?? (await dummy));
    if (!operator || !right) throw unauthorized("That email and password do not match an operator.");
    if (operator.totp) {
      // The password was right. Only now is it said that a code is wanted, and nothing is opened without one.
      const code = (given.code ?? "").trim();
      if (!code) throw new DomainError(401, "two_step_required", "Enter the six-digit code from your authenticator app.");
      const step = verifyTotp(decryptSecret(operator.totp, config.secretsKey), code);
      if (step !== null && (operator.last_step === null || step > Number(operator.last_step))) {
        await pool.query("UPDATE operators SET totp_last_step = $2 WHERE id = $1", [operator.id, step]);
      } else {
        // Not a code from the app, or one already used. A recovery code, each good once, is the other way in.
        const used = await pool.query("UPDATE operators SET recovery_code_hashes = array_remove(recovery_code_hashes, $2) WHERE id = $1 AND $2 = ANY (recovery_code_hashes)", [operator.id, hashToken(code.toLowerCase())]);
        if (used.rowCount === 0) throw new DomainError(401, "two_step_wrong", "That code is not right. Codes change every thirty seconds, and each works once.");
      }
    }
    return open(reply, operator.id);
  }

  return { enabled: key !== null, requireOperator, allow, audit, signIn };
}

export type OperatorAccess = ReturnType<typeof operatorAccess>;
