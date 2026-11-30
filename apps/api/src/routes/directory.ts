import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { permissionsFor, requirePermission } from "../lib/permissions.ts";

// The directory: who is on the team, what each person looks after, who works
// each queue, and who to go to when its work is stuck. Read by everyone on
// the team. It shows names and responsibilities, never an email address.

const profileBody = z.object({
  responsibilities: z.string().trim().max(200).nullable().optional(),
  away_until: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});
const leadBody = z.object({ membership_id: z.uuid().nullable() });
const id = z.object({ id: z.uuid() });

export function registerDirectoryApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const read = { preHandler: [requireStaff(pool, config)] };
  // The whole team is listed, whichever desk the reader is working in.
  const whole = { unscoped: true };

  app.get("/v1/agent/directory", read, async (request) => {
    const staff = request.staff!;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const people = await tx.query<{
          id: string;
          display_name: string;
          role: "admin" | "agent";
          role_name: string | null;
          custom: string[] | null;
          desks: string[];
          responsibilities: string | null;
          away_until: string | null;
          queues: string[];
          queue_tags: { name: string; color: string }[];
          services: string[];
        }>(
          `SELECT m.id, m.display_name, m.role, r.name AS role_name, r.permissions AS custom, m.desks, m.responsibilities,
                  CASE WHEN m.away_until >= current_date THEN m.away_until::text END AS away_until,
                  COALESCE((SELECT array_agg(t.name ORDER BY t.name) FROM team_memberships tm JOIN teams t ON t.id = tm.team_id WHERE tm.membership_id = m.id), '{}') AS queues,
                  -- The same queues with their colours, so they can be shown as they are everywhere else.
                  COALESCE((SELECT json_agg(json_build_object('name', t.name, 'color', t.color) ORDER BY t.name) FROM team_memberships tm JOIN teams t ON t.id = tm.team_id WHERE tm.membership_id = m.id), '[]') AS queue_tags,
                  -- A confidential service is not named beside a person: that would say who handles it.
                  COALESCE((SELECT array_agg(s.name ORDER BY s.name) FROM service_staff ss JOIN services s ON s.id = ss.service_id
                             WHERE ss.membership_id = m.id AND NOT s.confidential AND s.archived_at IS NULL), '{}') AS services
             FROM staff_memberships m LEFT JOIN roles r ON r.id = m.custom_role_id
            WHERE m.deactivated_at IS NULL AND NOT m.demo_visitor
            ORDER BY lower(m.display_name)`,
        );
        const teams = await tx.query(
          `SELECT t.id, t.name, t.color, t.desk, t.is_fallback, t.description, t.lead_id, lead.display_name AS lead_name,
                  COALESCE((SELECT json_agg(json_build_object('id', m.id, 'name', m.display_name) ORDER BY lower(m.display_name))
                              FROM team_memberships tm JOIN staff_memberships m ON m.id = tm.membership_id AND m.deactivated_at IS NULL
                             WHERE tm.team_id = t.id), '[]') AS members,
                  -- The queue's own channel, where it has one that everyone may read.
                  (SELECT json_build_object('id', c.id, 'name', c.name) FROM channels c
                    WHERE c.team_id = t.id AND c.archived_at IS NULL AND c.visibility = 'workspace' ORDER BY c.created_at LIMIT 1) AS channel
             FROM teams t LEFT JOIN staff_memberships lead ON lead.id = t.lead_id AND lead.deactivated_at IS NULL
            ORDER BY t.desk, lower(t.name)`,
        );
        return {
          people: people.rows.map(({ custom, role_name: roleName, ...person }) => {
            const may = permissionsFor(person.role, person.role === "admin" ? null : custom);
            return {
              ...person,
              role_name: person.role === "admin" ? "Administrator" : (roleName ?? "Agent"),
              // What they can be asked about, beyond everyday work.
              administers: [
                ...(may.includes("developer.manage") ? ["Integrations"] : []),
                ...(may.includes("settings.manage") ? ["Desk settings"] : []),
                ...(may.includes("billing.manage") ? ["Billing"] : []),
              ],
            };
          }),
          teams: teams.rows,
        };
      },
      whole,
    );
  });

  /** What I look after, and whether I am away. Each person sets their own. */
  app.put("/v1/staff/profile", read, async (request, reply) => {
    const body = profileBody.parse(request.body);
    const staff = request.staff!;
    await withWorkspace(
      pool,
      staff.workspaceId,
      (tx) =>
        tx.query(
          `UPDATE staff_memberships
              SET responsibilities = CASE WHEN $2 THEN $3 ELSE responsibilities END,
                  away_until = CASE WHEN $4 THEN $5::date ELSE away_until END
            WHERE id = $1`,
          [staff.membershipId, body.responsibilities !== undefined, body.responsibilities || null, body.away_until !== undefined, body.away_until ?? null],
        ),
      whole,
    );
    return reply.code(204).send();
  });

  /** Who to go to when this queue's work is stuck. */
  app.put("/v1/admin/queues/:id/lead", { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] }, async (request, reply) => {
    const body = leadBody.parse(request.body);
    const staff = request.staff!;
    await withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        if (body.membership_id && (await tx.query("SELECT 1 FROM staff_memberships WHERE id = $1 AND deactivated_at IS NULL", [body.membership_id])).rowCount === 0) {
          throw new DomainError(422, "unknown_member", "That person is not on the team.");
        }
        const updated = await tx.query("UPDATE teams SET lead_id = $2 WHERE id = $1", [id.parse(request.params).id, body.membership_id]);
        if (updated.rowCount === 0) throw new DomainError(404, "not_found", "Queue not found");
      },
      whole,
    );
    return reply.code(204).send();
  });
}
