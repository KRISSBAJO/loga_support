import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { decryptSecret, encryptSecret, isTeamsWebhook, sendTeams, withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";

// Who is on call, who is tried next, and what the workspace insists on.
//
//   GET /v1/agent/oncall                  anyone on the team: who is on call now
//   /v1/admin/oncall/schedules...         an administrator keeps the rotas
//   /v1/admin/escalation-policies...      and the chains
//   /v1/admin/notification-policy         what nobody can turn off, and Teams
//   GET /v1/admin/notifications/deliveries  what was sent to whom, and how it went

const id = z.object({ id: z.uuid() });
const two = z.object({ id: z.uuid(), other: z.uuid() });
const name = z.string().trim().min(1).max(60);
const KINDS = ["mention", "reply", "assigned", "escalation", "reminder"] as const;

const scheduleBody = z.object({
  name,
  shift_days: z.number().int().min(1).max(28),
  starts_at: z.iso.datetime({ offset: true }).optional(),
  // In the order they take their turn.
  member_ids: z.array(z.uuid()).max(50),
});
const overrideBody = z.object({
  membership_id: z.uuid(),
  starts_at: z.iso.datetime({ offset: true }),
  ends_at: z.iso.datetime({ offset: true }),
  reason: z.string().trim().max(200).optional(),
});
const policyBody = z.object({
  name,
  steps: z
    .array(z.object({ after_minutes: z.number().int().min(0).max(10080), schedule_id: z.uuid().nullable().optional(), membership_id: z.uuid().nullable().optional() }))
    .min(1)
    .max(10),
});
const notificationPolicyBody = z
  .object({
    mandatory_kinds: z.array(z.enum(KINDS)).max(KINDS.length),
    urgent_always_breaks: z.boolean(),
    text_allowed: z.boolean(),
    // Write-only. null removes it.
    teams_webhook_url: z.string().trim().max(2000).nullable(),
  })
  .partial();

export interface OncallApiOptions {
  /** Stands in for Teams in tests. */
  fetch?: typeof fetch;
}

const SCHEDULE = `s.id, s.name, s.shift_days, s.starts_at,
  COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.display_name, 'active', m.deactivated_at IS NULL) ORDER BY om.position)
              FROM oncall_members om JOIN staff_memberships m ON m.id = om.membership_id WHERE om.schedule_id = s.id), '[]') AS members,
  (SELECT json_build_object('id', m.id, 'name', m.display_name) FROM staff_memberships m WHERE m.id = oncall_at(s.id)) AS on_call,
  -- When the person on call now hands over: the end of their cover, or of this turn of the rota.
  COALESCE((SELECT min(o.ends_at) FROM oncall_overrides o WHERE o.schedule_id = s.id AND now() >= o.starts_at AND now() < o.ends_at),
           s.starts_at + make_interval(days => s.shift_days * (floor(GREATEST(extract(epoch FROM now() - s.starts_at), 0) / (s.shift_days * 86400))::int + 1))) AS until,
  (SELECT json_build_object('id', m.id, 'name', m.display_name) FROM staff_memberships m
    WHERE m.id = oncall_at(s.id, s.starts_at + make_interval(days => s.shift_days * (floor(GREATEST(extract(epoch FROM now() - s.starts_at), 0) / (s.shift_days * 86400))::int + 1)))) AS next,
  COALESCE((SELECT json_agg(json_build_object('id', o.id, 'membership_id', o.membership_id, 'name', m.display_name, 'starts_at', o.starts_at, 'ends_at', o.ends_at, 'reason', o.reason) ORDER BY o.starts_at)
              FROM oncall_overrides o JOIN staff_memberships m ON m.id = o.membership_id WHERE o.schedule_id = s.id AND o.ends_at > now()), '[]') AS overrides`;

const POLICY = `p.id, p.name,
  COALESCE((SELECT json_agg(json_build_object('position', st.position, 'after_minutes', st.after_minutes, 'schedule_id', st.schedule_id, 'schedule_name', sch.name,
                                              'membership_id', st.membership_id, 'member_name', m.display_name) ORDER BY st.position)
              FROM escalation_steps st LEFT JOIN oncall_schedules sch ON sch.id = st.schedule_id LEFT JOIN staff_memberships m ON m.id = st.membership_id
             WHERE st.policy_id = p.id), '[]') AS steps,
  COALESCE((SELECT json_agg(json_build_object('id', i.id, 'name', i.name) ORDER BY i.name) FROM integrations i WHERE i.escalation_policy_id = p.id), '[]') AS used_by`;

export function registerOncallApi(app: FastifyInstance, pool: Pool, config: Config, options: OncallApiOptions = {}): void {
  const read = { preHandler: [requireStaff(pool, config)] };
  const admin = { preHandler: [requireStaff(pool, config), requirePermission("developer.manage")] };
  const as = <T>(request: FastifyRequest, fn: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(pool, request.staff!.workspaceId, fn);
  const audit = (tx: Tx, request: FastifyRequest, action: string, type: string, target: string | null, data: object = {}) =>
    tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, $4, $5, $6)", [
      request.staff!.workspaceId, request.staff!.membershipId, action, type, target, JSON.stringify(data),
    ]);
  const named = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new DomainError(409, "name_taken", "Something here already has that name.");
      throw error;
    }
  };
  const activeMembers = async (tx: Tx, ids: string[]) => {
    if (ids.length === 0) return;
    const found = await tx.query("SELECT 1 FROM staff_memberships WHERE id = ANY($1::uuid[]) AND deactivated_at IS NULL AND NOT support_visitor", [ids]);
    if (found.rowCount !== new Set(ids).size) throw new DomainError(422, "unknown_member", "One of those people is not on the team.");
  };

  // ---- Who is on call ----
  app.get("/v1/agent/oncall", read, async (request) => ({ schedules: (await as(request, (tx) => tx.query(`SELECT ${SCHEDULE} FROM oncall_schedules s ORDER BY lower(s.name)`))).rows }));

  // ---- Rotas ----
  const saveSchedule = async (request: FastifyRequest, scheduleId: string | null) => {
    const body = scheduleBody.parse(request.body);
    if (new Set(body.member_ids).size !== body.member_ids.length) throw new DomainError(422, "listed_twice", "Someone is in the rota twice.");
    return as(request, async (tx) => {
      await activeMembers(tx, body.member_ids);
      const saved = await named(() =>
        scheduleId
          ? tx.query<{ id: string }>("UPDATE oncall_schedules SET name = $2, shift_days = $3, starts_at = COALESCE($4, starts_at) WHERE id = $1 RETURNING id", [scheduleId, body.name, body.shift_days, body.starts_at ?? null])
          : tx.query<{ id: string }>("INSERT INTO oncall_schedules (workspace_id, name, shift_days, starts_at) VALUES ($1, $2, $3, COALESCE($4, date_trunc('day', now()))) RETURNING id", [request.staff!.workspaceId, body.name, body.shift_days, body.starts_at ?? null]),
      );
      const found = saved.rows[0];
      if (!found) throw new DomainError(404, "not_found", "That rota no longer exists.");
      await tx.query("DELETE FROM oncall_members WHERE schedule_id = $1", [found.id]);
      for (const [index, member] of body.member_ids.entries()) {
        await tx.query("INSERT INTO oncall_members (workspace_id, schedule_id, membership_id, position) VALUES ($1, $2, $3, $4)", [request.staff!.workspaceId, found.id, member, index + 1]);
      }
      await audit(tx, request, scheduleId ? "oncall.schedule_changed" : "oncall.schedule_created", "oncall_schedule", found.id, { name: body.name, people: body.member_ids.length, shift_days: body.shift_days });
      return (await tx.query(`SELECT ${SCHEDULE} FROM oncall_schedules s WHERE s.id = $1`, [found.id])).rows[0];
    });
  };
  app.post("/v1/admin/oncall/schedules", admin, async (request, reply) => reply.code(201).send(await saveSchedule(request, null)));
  app.put("/v1/admin/oncall/schedules/:id", admin, (request) => saveSchedule(request, id.parse(request.params).id));
  app.delete("/v1/admin/oncall/schedules/:id", admin, async (request, reply) => {
    const scheduleId = id.parse(request.params).id;
    await as(request, async (tx) => {
      const used = await tx.query<{ name: string }>("SELECT p.name FROM escalation_steps st JOIN escalation_policies p ON p.id = st.policy_id WHERE st.schedule_id = $1 LIMIT 1", [scheduleId]);
      if (used.rows[0]) throw new DomainError(409, "in_use", `The chain "${used.rows[0].name}" pages whoever is on call here. Change that chain first.`);
      const gone = await tx.query("DELETE FROM oncall_schedules WHERE id = $1", [scheduleId]);
      if (gone.rowCount) await audit(tx, request, "oncall.schedule_removed", "oncall_schedule", scheduleId);
    });
    return reply.code(204).send();
  });

  /** Someone covers for a while. Whoever was added last is on call where two overlap. */
  app.post("/v1/admin/oncall/schedules/:id/overrides", admin, async (request, reply) => {
    const scheduleId = id.parse(request.params).id;
    const body = overrideBody.parse(request.body);
    if (new Date(body.ends_at) <= new Date(body.starts_at)) throw new DomainError(422, "ends_before_start", "Cover has to end after it starts.");
    if (new Date(body.ends_at) <= new Date()) throw new DomainError(422, "in_the_past", "That cover is already over.");
    const made = await as(request, async (tx) => {
      if ((await tx.query("SELECT 1 FROM oncall_schedules WHERE id = $1", [scheduleId])).rowCount === 0) throw new DomainError(404, "not_found", "That rota no longer exists.");
      await activeMembers(tx, [body.membership_id]);
      const created = await tx.query<{ id: string }>(
        "INSERT INTO oncall_overrides (workspace_id, schedule_id, membership_id, starts_at, ends_at, reason, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
        [request.staff!.workspaceId, scheduleId, body.membership_id, body.starts_at, body.ends_at, body.reason || null, request.staff!.membershipId],
      );
      await audit(tx, request, "oncall.cover_added", "oncall_schedule", scheduleId, { membership_id: body.membership_id, starts_at: body.starts_at, ends_at: body.ends_at });
      return created.rows[0]!;
    });
    return reply.code(201).send(made);
  });
  app.delete("/v1/admin/oncall/schedules/:id/overrides/:other", admin, async (request, reply) => {
    const params = two.parse(request.params);
    await as(request, async (tx) => {
      const gone = await tx.query("DELETE FROM oncall_overrides WHERE id = $2 AND schedule_id = $1", [params.id, params.other]);
      if (gone.rowCount) await audit(tx, request, "oncall.cover_removed", "oncall_schedule", params.id);
    });
    return reply.code(204).send();
  });

  // ---- Chains ----
  app.get("/v1/admin/escalation-policies", admin, async (request) => ({ policies: (await as(request, (tx) => tx.query(`SELECT ${POLICY} FROM escalation_policies p ORDER BY lower(p.name)`))).rows }));

  const savePolicy = async (request: FastifyRequest, policyId: string | null) => {
    const body = policyBody.parse(request.body);
    for (const step of body.steps) {
      if (Boolean(step.schedule_id) === Boolean(step.membership_id)) throw new DomainError(422, "step_needs_one", "Each step pages whoever is on call for a rota, or one named person. Choose one.");
    }
    for (let index = 1; index < body.steps.length; index++) {
      if (body.steps[index]!.after_minutes <= body.steps[index - 1]!.after_minutes) throw new DomainError(422, "steps_out_of_order", "Each step has to come later than the one before it.");
    }
    return as(request, async (tx) => {
      await activeMembers(tx, body.steps.flatMap((step) => (step.membership_id ? [step.membership_id] : [])));
      const schedules = [...new Set(body.steps.flatMap((step) => (step.schedule_id ? [step.schedule_id] : [])))];
      if (schedules.length && (await tx.query("SELECT 1 FROM oncall_schedules WHERE id = ANY($1::uuid[])", [schedules])).rowCount !== schedules.length) {
        throw new DomainError(422, "unknown_schedule", "One of those rotas no longer exists.");
      }
      const saved = await named(() =>
        policyId
          ? tx.query<{ id: string }>("UPDATE escalation_policies SET name = $2 WHERE id = $1 RETURNING id", [policyId, body.name])
          : tx.query<{ id: string }>("INSERT INTO escalation_policies (workspace_id, name) VALUES ($1, $2) RETURNING id", [request.staff!.workspaceId, body.name]),
      );
      const found = saved.rows[0];
      if (!found) throw new DomainError(404, "not_found", "That chain no longer exists.");
      await tx.query("DELETE FROM escalation_steps WHERE policy_id = $1", [found.id]);
      for (const [index, step] of body.steps.entries()) {
        await tx.query("INSERT INTO escalation_steps (workspace_id, policy_id, position, after_minutes, schedule_id, membership_id) VALUES ($1, $2, $3, $4, $5, $6)", [
          request.staff!.workspaceId, found.id, index + 1, step.after_minutes, step.schedule_id ?? null, step.membership_id ?? null,
        ]);
      }
      await audit(tx, request, policyId ? "escalation.policy_changed" : "escalation.policy_created", "escalation_policy", found.id, { name: body.name, steps: body.steps.length });
      return (await tx.query(`SELECT ${POLICY} FROM escalation_policies p WHERE p.id = $1`, [found.id])).rows[0];
    });
  };
  app.post("/v1/admin/escalation-policies", admin, async (request, reply) => reply.code(201).send(await savePolicy(request, null)));
  app.put("/v1/admin/escalation-policies/:id", admin, (request) => savePolicy(request, id.parse(request.params).id));
  app.delete("/v1/admin/escalation-policies/:id", admin, async (request, reply) => {
    const policyId = id.parse(request.params).id;
    await as(request, async (tx) => {
      const used = await tx.query<{ name: string }>("SELECT name FROM integrations WHERE escalation_policy_id = $1 LIMIT 1", [policyId]);
      if (used.rows[0]) throw new DomainError(409, "in_use", `${used.rows[0].name} follows this chain. Give it another, or none, first.`);
      const gone = await tx.query("DELETE FROM escalation_policies WHERE id = $1", [policyId]);
      if (gone.rowCount) await audit(tx, request, "escalation.policy_removed", "escalation_policy", policyId);
    });
    return reply.code(204).send();
  });

  // ---- What the workspace insists on ----
  const policyNow = (tx: Tx) =>
    tx
      .query(
        `SELECT COALESCE(p.mandatory_kinds, '{}') AS mandatory_kinds, COALESCE(p.urgent_always_breaks, false) AS urgent_always_breaks, COALESCE(p.text_allowed, true) AS text_allowed,
                p.teams_webhook_ciphertext IS NOT NULL AS teams_connected, p.teams_ok_at, p.teams_error
           FROM workspaces w LEFT JOIN notification_policies p ON p.workspace_id = w.id WHERE w.id = current_workspace_id()`,
      )
      .then((found) => ({
        ...found.rows[0],
        // Which ways of texting this server can use at all.
        available: { sms: Boolean(config.text.twilio || config.text.termii), whatsapp: Boolean(config.text.whatsapp), sms_services: [config.text.twilio ? "Twilio" : null, config.text.termii ? "Termii" : null].filter(Boolean) },
      }));

  app.get("/v1/admin/notification-policy", admin, (request) => as(request, policyNow));

  app.put("/v1/admin/notification-policy", admin, async (request) => {
    const body = notificationPolicyBody.parse(request.body);
    if (body.teams_webhook_url && !isTeamsWebhook(body.teams_webhook_url)) {
      throw new DomainError(422, "not_a_teams_webhook", "That is not a Microsoft Teams webhook address. Copy it from the workflow or connector in Teams.");
    }
    return as(request, async (tx) => {
      await tx.query("INSERT INTO notification_policies (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING", [request.staff!.workspaceId]);
      await tx.query(
        `UPDATE notification_policies SET
                mandatory_kinds = COALESCE($2, mandatory_kinds), urgent_always_breaks = COALESCE($3, urgent_always_breaks), text_allowed = COALESCE($4, text_allowed),
                teams_webhook_ciphertext = CASE WHEN $5 THEN $6 ELSE teams_webhook_ciphertext END,
                teams_ok_at = CASE WHEN $5 THEN NULL ELSE teams_ok_at END, teams_error = CASE WHEN $5 THEN NULL ELSE teams_error END, updated_at = now()
          WHERE workspace_id = $1`,
        [
          request.staff!.workspaceId, body.mandatory_kinds ?? null, body.urgent_always_breaks ?? null, body.text_allowed ?? null,
          body.teams_webhook_url !== undefined, body.teams_webhook_url ? encryptSecret(body.teams_webhook_url, config.secretsKey) : null,
        ],
      );
      // The address itself is never written to the audit log.
      await audit(tx, request, "notifications.policy_changed", "workspace", request.staff!.workspaceId, { ...body, ...(body.teams_webhook_url !== undefined ? { teams_webhook_url: body.teams_webhook_url ? "set" : "removed" } : {}) });
      return policyNow(tx);
    });
  });

  app.post("/v1/admin/notification-policy/teams-test", admin, async (request) =>
    as(request, async (tx) => {
      const found = await tx.query<{ hook: string | null; name: string }>(
        "SELECT p.teams_webhook_ciphertext AS hook, w.name FROM workspaces w LEFT JOIN notification_policies p ON p.workspace_id = w.id WHERE w.id = current_workspace_id()",
      );
      const hook = found.rows[0]?.hook;
      if (!hook) throw new DomainError(422, "teams_not_connected", "Save a Teams webhook address first.");
      const sent = await sendTeams(options.fetch ?? fetch, decryptSecret(hook, config.secretsKey), `This is a test from ${found.rows[0]!.name}.`, config.webOrigin, "If you can read this, pages about alerts will be posted here.");
      await tx.query("UPDATE notification_policies SET teams_ok_at = CASE WHEN $2 THEN now() ELSE teams_ok_at END, teams_error = $3 WHERE workspace_id = $1", [request.staff!.workspaceId, sent.ok, sent.ok ? null : sent.error]);
      return { ok: sent.ok, error: sent.ok ? null : sent.error };
    }),
  );

  // ---- The record ----
  app.get("/v1/admin/notifications/deliveries", admin, async (request) => {
    const query = z
      .object({
        before: z.string().regex(/^\d{1,18}$/).optional(),
        status: z.enum(["sent", "failed", "held", "skipped"]).optional(),
        route: z.enum(["push_web", "push_mobile", "email", "sms", "whatsapp", "teams"]).optional(),
        member_id: z.uuid().optional(),
      })
      .parse(request.query);
    return as(request, async (tx) => ({
      deliveries: (await tx.query("SELECT d.id::text AS id, d.notification_id::text AS notification_id, d.membership_id, d.person, d.kind, d.title, d.urgent, d.route, d.status, d.reason, d.device_label AS via, d.created_at, d.opened_at FROM workspace_delivery_log($1, $2, $3, $4, 100) d", [
        query.before ?? null, query.status ?? null, query.route ?? null, query.member_id ?? null,
      ])).rows,
      // The last seven days.
      summary: (await tx.query("SELECT route, status, total FROM workspace_delivery_summary()")).rows,
    }));
  });
}
