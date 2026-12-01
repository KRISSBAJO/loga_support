import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hashToken, withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff, STAFF_COOKIE } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { hashPassword, verifyPassword } from "../lib/secrets.ts";

// Choosing a new password while signed in.
//
// It needs proof of who is asking. Either the current password, or having
// come in within the last half hour through a link sent to their email: that
// is how someone who forgot their password gets a new one. Afterwards every
// other session of theirs is ended, so whoever else had the old one is out.

const LINK_PROOF_MINUTES = 30;
const body = z.object({
  new_password: z.string().min(10, "Use at least 10 characters.").max(200),
  current_password: z.string().min(1).max(500).optional(),
});

export function registerPasswordApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const mine = { preHandler: [requireStaff(pool, config)] };
  const session = (request: FastifyRequest) => request.staff?.sessionTokenHash ?? hashToken(request.cookies[STAFF_COOKIE] ?? "");
  /** Whether this session began, recently enough, with a link sent to the person's email. */
  const provedByLink = async (request: FastifyRequest) =>
    (await pool.query(`SELECT 1 FROM staff_sessions WHERE token_hash = $1 AND by_link AND created_at > now() - make_interval(mins => $2)`, [session(request), LINK_PROOF_MINUTES])).rowCount === 1;

  /** Whether a new password can be set now without typing the current one. */
  app.get("/v1/staff/password", mine, async (request) => ({ needs_current: !(await provedByLink(request)), link_proof_minutes: LINK_PROOF_MINUTES }));

  app.put("/v1/staff/password", mine, async (request, reply) => {
    const staff = request.staff!;
    if (staff.demoVisitor || staff.supportVisitor) throw new DomainError(403, "forbidden", "This account has no password of its own.");
    const input = body.parse(request.body);
    if (!(await provedByLink(request))) {
      if (!input.current_password) {
        throw new DomainError(422, "current_password_needed", "Type your current password. If you have forgotten it, sign out and use \"Email me a sign-in link\", then set a new one within half an hour.");
      }
      const stored = await pool.query<{ hash: string | null }>("SELECT staff_password_hash($1) AS hash", [staff.staffUserId]);
      if (!stored.rows[0]?.hash || !(await verifyPassword(input.current_password, stored.rows[0].hash))) {
        throw new DomainError(422, "wrong_current_password", "That is not your current password.");
      }
    }
    await pool.query("SELECT set_staff_password($1, $2)", [staff.staffUserId, await hashPassword(input.new_password)]);
    // Everyone else who was signed in as this person is signed out. This browser stays in.
    const ended = await pool.query("UPDATE staff_sessions SET revoked_at = now() WHERE staff_user_id = $1 AND token_hash <> $2 AND revoked_at IS NULL", [staff.staffUserId, session(request)]);
    // A link proves who they are once: the next change needs the new password.
    await pool.query("UPDATE staff_sessions SET by_link = false WHERE token_hash = $1", [session(request)]);
    await withWorkspace(pool, staff.workspaceId, (tx) =>
      tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data) VALUES ($1, 'staff', $2, 'staff.password_changed', $3)", [
        staff.workspaceId, staff.membershipId, JSON.stringify({ other_sessions_ended: ended.rowCount ?? 0 }),
      ]),
    );
    return reply.code(204).send();
  });
}
