import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff, STAFF_COOKIE } from "../lib/auth.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import { OPERATOR_PERMISSIONS, OPERATOR_ROLES, operatorAccess } from "../lib/operator.ts";
import { requireAdministrator } from "../lib/permissions.ts";
import { stateOf, type PlanRow } from "../lib/plan.ts";
import { hashPassword, hashToken, randomToken } from "../lib/secrets.ts";

// The site admin: looking after the platform's workspaces, people and money.
//
// What an operator sees here is plans, counts and the names of staff. It is
// never a request, a customer or a note: looking at those needs support
// access, which the workspace's own administrator must have allowed, which is
// read-only, which ends by itself, and which the workspace can see in its own
// audit log. Everything an operator does is written to operator_audit under
// their name.

const id = z.object({ id: z.uuid() });
const operatorBody = z.object({
  email: z.email().max(320),
  display_name: z.string().trim().min(1).max(80),
  role: z.enum(OPERATOR_ROLES),
  password: z.string().min(12, "Use at least 12 characters.").max(200),
});
const operatorChange = z.object({
  display_name: z.string().trim().min(1).max(80).optional(),
  role: z.enum(OPERATOR_ROLES).optional(),
  password: z.string().min(12, "Use at least 12 characters.").max(200).optional(),
  disabled: z.boolean().optional(),
});
const reason = z.string().trim().min(5, "Say why, in a few words. It is kept.").max(500);

interface Listed {
  id: string;
  billing_status: PlanRow["status"] | null;
  trial_ends_at: Date | null;
  cancel_at_period_end: boolean;
  support_access_until: Date | null;
}
/** Where a workspace stands with its plan, in one word. */
const planOf = (row: Listed) => (row.billing_status && row.trial_ends_at ? stateOf({ status: row.billing_status, trial_ends_at: row.trial_ends_at, cancel_at_period_end: row.cancel_at_period_end }) : "none");

export function registerSiteAdminApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const access = operatorAccess(pool, config);
  const { allow, audit } = access;
  const list = async () => (await pool.query<Listed>("SELECT * FROM ops_workspace_list()")).rows.map((row) => ({ ...row, plan: planOf(row) }));
  const one = async (workspaceId: string) => {
    const found = (await list()).find((row) => row.id === workspaceId);
    if (!found) throw notFound("Workspace");
    return found;
  };

  app.get("/v1/ops/me", allow(), async (request) => ({
    name: request.operator!.name,
    role: request.operator!.role,
    permissions: request.operator!.permissions,
    // Opened with the shared key, not as a named person.
    platform_key: request.operator!.id === null,
  }));

  // ---- Operators ----
  app.get("/v1/ops/operators", allow(), async () => {
    const { rows } = await pool.query(
      `SELECT o.id, o.email, o.display_name, o.role, o.created_at, o.disabled_at IS NULL AS active, o.last_sign_in_at
         FROM operators o ORDER BY (o.disabled_at IS NOT NULL), lower(o.display_name)`,
    );
    return { operators: rows, roles: OPERATOR_ROLES, permissions: OPERATOR_PERMISSIONS };
  });

  app.post("/v1/ops/operators", allow("operators.manage"), async (request, reply) => {
    const body = operatorBody.parse(request.body);
    try {
      const made = await pool.query<{ id: string }>(
        "INSERT INTO operators (email, display_name, role, password_hash, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [body.email, body.display_name, body.role, await hashPassword(body.password), request.operator!.id],
      );
      await audit(request, "operator.added", { target: `operator:${made.rows[0]!.id}`, data: { name: body.display_name, role: body.role } });
      return reply.code(201).send({ id: made.rows[0]!.id });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new DomainError(409, "email_taken", "There is already an operator with that email address.");
      throw error;
    }
  });

  app.patch("/v1/ops/operators/:id", allow("operators.manage"), async (request, reply) => {
    const operatorId = id.parse(request.params).id;
    const body = operatorChange.parse(request.body);
    // Nobody locks themselves out, or quietly makes themselves less than they are, by accident.
    if (operatorId === request.operator!.id && (body.disabled === true || (body.role !== undefined && body.role !== request.operator!.role))) {
      throw new DomainError(422, "not_yourself", "Ask another owner to change your own role or turn your account off.");
    }
    const updated = await pool.query<{ display_name: string }>(
      `UPDATE operators SET display_name = COALESCE($2, display_name), role = COALESCE($3, role),
              password_hash = COALESCE($4, password_hash),
              disabled_at = CASE WHEN $5::boolean IS NULL THEN disabled_at WHEN $5 THEN COALESCE(disabled_at, now()) ELSE NULL END
        WHERE id = $1 RETURNING display_name`,
      [operatorId, body.display_name ?? null, body.role ?? null, body.password ? await hashPassword(body.password) : null, body.disabled ?? null],
    );
    if (!updated.rows[0]) throw notFound("Operator");
    // A new password or a disabled account ends that operator's open sessions.
    if (body.password || body.disabled) await pool.query("UPDATE operator_sessions SET revoked_at = now() WHERE operator_id = $1 AND revoked_at IS NULL AND id <> $2", [operatorId, request.operator!.sessionId]);
    await audit(request, "operator.changed", { target: `operator:${operatorId}`, data: { name: updated.rows[0].display_name, role: body.role, disabled: body.disabled, password_changed: body.password !== undefined } });
    return reply.code(204).send();
  });

  // ---- Workspaces ----
  app.get("/v1/ops/workspaces/all", allow(), async () => ({ workspaces: await list() }));

  app.get("/v1/ops/workspaces/:id", allow(), async (request) => {
    const workspaceId = id.parse(request.params).id;
    const workspace = await one(workspaceId);
    const inside = await withWorkspace(pool, workspaceId, async (tx) => ({
      people: (
        await tx.query(
          `SELECT m.id, m.staff_user_id, m.display_name, m.role, staff_email_for_membership(m.id) AS email, m.desks, m.deactivated_at IS NULL AS active, m.created_at,
                  (SELECT max(s.created_at) FROM staff_sessions s WHERE s.membership_id = m.id) AS last_sign_in_at
             FROM staff_memberships m WHERE NOT m.demo_visitor AND NOT m.support_visitor
            ORDER BY (m.deactivated_at IS NOT NULL), (m.role <> 'admin'), lower(m.display_name)`,
        )
      ).rows,
      setup: (
        await tx.query(
          `SELECT (SELECT hostname FROM custom_domains WHERE verified_at IS NOT NULL LIMIT 1) AS custom_domain,
                  (SELECT domain FROM sending_domains WHERE verified_at IS NOT NULL LIMIT 1) AS sending_domain,
                  (SELECT protocol FROM sso_connections WHERE enabled LIMIT 1) AS single_sign_on,
                  EXISTS (SELECT 1 FROM scim_tokens) AS directory_sync,
                  EXISTS (SELECT 1 FROM slack_connections) AS slack,
                  (SELECT count(*)::int FROM applications) AS applications,
                  (SELECT count(*)::int FROM webhook_endpoints WHERE disabled_at IS NULL) AS webhooks,
                  (SELECT count(*)::int FROM integrations) AS connected_apps,
                  (SELECT count(*)::int FROM automation_rules WHERE enabled) AS automation_rules,
                  (SELECT count(*)::int FROM channels WHERE archived_at IS NULL) AS channels,
                  (SELECT count(*)::int FROM articles WHERE status = 'published') AS published_articles`,
        )
      ).rows[0],
      // What happened lately, by its name only: no titles, no text.
      activity: (await tx.query("SELECT action, actor_type, created_at FROM audit_log ORDER BY id DESC LIMIT 25")).rows,
      support: (await tx.query("SELECT id, operator_name, reason, started_at, expires_at, ended_at FROM support_access ORDER BY started_at DESC LIMIT 20")).rows,
    }));
    const done = await pool.query(
      `SELECT a.action, a.target, a.data, a.created_at, COALESCE(o.display_name, 'Platform key') AS by
         FROM operator_audit a JOIN operator_sessions s ON s.id = a.session_id LEFT JOIN operators o ON o.id = s.operator_id
        WHERE a.workspace_id = $1 ORDER BY a.id DESC LIMIT 30`,
      [workspaceId],
    );
    return { workspace, ...inside, operator_actions: done.rows, support_allowed: workspace.support_access_until !== null && workspace.support_access_until > new Date() };
  });

  app.post("/v1/ops/workspaces/:id/suspend", allow("workspaces.manage"), async (request, reply) => {
    const workspaceId = id.parse(request.params).id;
    const body = z.object({ reason }).parse(request.body);
    const done = await pool.query<{ ok: boolean }>("SELECT ops_set_workspace($1, true, $2, NULL, false, NULL) AS ok", [workspaceId, body.reason]);
    if (!done.rows[0]?.ok) throw notFound("Workspace");
    await withWorkspace(pool, workspaceId, (tx) => tx.query("INSERT INTO audit_log (workspace_id, actor_type, action, data) VALUES ($1, 'operator', 'workspace.suspended', '{}')", [workspaceId]));
    await audit(request, "workspace.suspended", { workspaceId, data: { reason: body.reason } });
    return reply.code(204).send();
  });

  app.post("/v1/ops/workspaces/:id/reinstate", allow("workspaces.manage"), async (request, reply) => {
    const workspaceId = id.parse(request.params).id;
    const done = await pool.query<{ ok: boolean }>("SELECT ops_set_workspace($1, false, NULL, NULL, false, NULL) AS ok", [workspaceId]);
    if (!done.rows[0]?.ok) throw notFound("Workspace");
    await withWorkspace(pool, workspaceId, (tx) => tx.query("INSERT INTO audit_log (workspace_id, actor_type, action, data) VALUES ($1, 'operator', 'workspace.reinstated', '{}')", [workspaceId]));
    await audit(request, "workspace.reinstated", { workspaceId });
    return reply.code(204).send();
  });

  app.patch("/v1/ops/workspaces/:id", allow("workspaces.manage"), async (request, reply) => {
    const workspaceId = id.parse(request.params).id;
    const body = z.object({ flagged: z.boolean().optional(), note: z.string().trim().max(2000).nullable().optional() }).parse(request.body);
    const done = await pool.query<{ ok: boolean }>("SELECT ops_set_workspace($1, NULL, NULL, $2, $3, $4) AS ok", [workspaceId, body.flagged ?? null, body.note !== undefined, body.note ?? null]);
    if (!done.rows[0]?.ok) throw notFound("Workspace");
    await audit(request, body.flagged === undefined ? "workspace.noted" : body.flagged ? "workspace.flagged" : "workspace.unflagged", { workspaceId });
    return reply.code(204).send();
  });

  app.post("/v1/ops/workspaces/:id/trial", allow("billing.manage"), async (request, reply) => {
    const workspaceId = id.parse(request.params).id;
    const body = z.object({ ends_at: z.coerce.date(), reason }).parse(request.body);
    if (body.ends_at.getTime() > Date.now() + 366 * 86_400_000) throw new DomainError(422, "too_far", "A trial can be extended by a year at most.");
    const before = await one(workspaceId);
    const done = await pool.query<{ ok: boolean }>("SELECT ops_set_trial($1, $2) AS ok", [workspaceId, body.ends_at]);
    if (!done.rows[0]?.ok) throw new DomainError(409, "not_on_trial", "This workspace is paying, or has cancelled. Only a trial can be moved.");
    await withWorkspace(pool, workspaceId, (tx) =>
      tx.query("INSERT INTO audit_log (workspace_id, actor_type, action, data) VALUES ($1, 'operator', 'billing.trial_changed', $2)", [workspaceId, JSON.stringify({ ends_at: body.ends_at })]),
    );
    await audit(request, "workspace.trial_changed", { workspaceId, data: { from: before.trial_ends_at, to: body.ends_at, reason: body.reason } });
    return reply.code(204).send();
  });

  // ---- People ----
  app.get("/v1/ops/people", allow(), async (request) => {
    const { q } = z.object({ q: z.string().trim().min(2).max(100) }).parse(request.query);
    const { rows } = await pool.query("SELECT * FROM ops_find_people($1)", [q.replace(/[\\%_]/g, "\\$&")]);
    return { people: rows };
  });

  app.post("/v1/ops/people/:id/end-sessions", allow("people.manage"), async (request) => {
    const userId = id.parse(request.params).id;
    const body = z.object({ reason }).parse(request.body);
    const ended = await pool.query<{ n: number }>("SELECT ops_end_sessions($1) AS n", [userId]);
    await audit(request, "person.sessions_ended", { target: `staff_user:${userId}`, data: { sessions: ended.rows[0]!.n, reason: body.reason } });
    return { ended: ended.rows[0]!.n };
  });

  // ---- Money, growth, usage ----
  app.get("/v1/ops/money", allow("money.view"), async () => (await pool.query<{ money: object }>("SELECT ops_money() AS money")).rows[0]!.money);

  app.get("/v1/ops/growth", allow(), async (request) => {
    const { days } = z.object({ days: z.coerce.number().int().min(7).max(90).default(30) }).parse(request.query);
    return (await pool.query<{ growth: object }>("SELECT ops_growth($1) AS growth", [days])).rows[0]!.growth;
  });

  app.get("/v1/ops/usage", allow(), async () => ({ workspaces: (await pool.query("SELECT * FROM ops_usage()")).rows }));

  // ---- Support access ----
  /**
   * Starts a look inside a workspace: read-only, for a set time, and only if
   * the workspace has allowed it. Signs this browser in to the desk as the
   * support visitor.
   */
  app.post("/v1/ops/workspaces/:id/support-access", allow("support.access"), async (request, reply) => {
    const workspaceId = id.parse(request.params).id;
    const body = z.object({ reason, minutes: z.number().int().min(5).max(120).default(30) }).parse(request.body);
    const token = randomToken();
    const started = await pool.query<{ until: Date | null }>("SELECT ops_start_support_access($1, $2, $3, $4, $5, $6) AS until", [
      workspaceId, request.operator!.id, request.operator!.name, body.reason, body.minutes, hashToken(token),
    ]);
    const until = started.rows[0]?.until;
    if (!until) {
      throw new DomainError(403, "support_not_allowed", "This workspace has not allowed support access, or the time it allowed has run out. Ask its administrator to turn it on under Settings, Support access.");
    }
    await audit(request, "support.access_started", { workspaceId, data: { reason: body.reason, until } });
    reply.setCookie(STAFF_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: config.production, path: "/", expires: until });
    return reply.code(201).send({ until, url: config.webOrigin });
  });

  app.post("/v1/ops/workspaces/:id/support-access/end", allow("support.access"), async (request) => {
    const workspaceId = id.parse(request.params).id;
    const ended = await pool.query<{ n: number }>("SELECT end_support_access($1) AS n", [workspaceId]);
    await audit(request, "support.access_ended", { workspaceId });
    return { ended: ended.rows[0]!.n };
  });

  // ---- The workspace's side: its administrator allows support to look, and sees every time they did ----
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdministrator] };

  app.get("/v1/admin/support-access", adminOnly, async (request) =>
    withWorkspace(pool, request.staff!.workspaceId, async (tx) => ({
      allowed_until: (await tx.query<{ support_access_until: Date | null }>("SELECT support_access_until FROM workspaces")).rows[0]?.support_access_until ?? null,
      history: (await tx.query("SELECT id, operator_name, reason, started_at, expires_at, ended_at FROM support_access ORDER BY started_at DESC LIMIT 50")).rows,
    })),
  );

  app.put("/v1/admin/support-access", adminOnly, async (request, reply) => {
    const body = z.object({ hours: z.union([z.literal(0), z.literal(1), z.literal(4), z.literal(24), z.literal(72)]) }).parse(request.body);
    const staff = request.staff!;
    await withWorkspace(pool, staff.workspaceId, async (tx) => {
      await tx.query("SELECT set_support_access($1)", [body.hours === 0 ? null : new Date(Date.now() + body.hours * 3_600_000)]);
      await tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, data) VALUES ($1, 'staff', $2, $3, $4)", [
        staff.workspaceId, staff.membershipId, body.hours === 0 ? "support.access_withdrawn" : "support.access_allowed", JSON.stringify({ hours: body.hours }),
      ]);
    });
    return reply.code(204).send();
  });
}
