import type { Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { AGENT_PERMISSIONS, ALL_PERMISSIONS, knownPermissions, PERMISSIONS, type Permission } from "../lib/permissions.ts";

// Custom roles: named sets of permissions an administrator gives to agents.
// The two built-in roles, Administrator and Agent, are not rows; they are
// described here so the page can show all roles together.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface RoleInput {
  name: string;
  description?: string | null | undefined;
  permissions: Permission[];
}

const MAX_ROLES = 30;
const notFound = () => new DomainError(404, "role_not_found", "That role does not exist.");

async function audit(tx: Tx, actor: Actor, action: string, id: string, data: object): Promise<void> {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'role', $4, $5)`,
    [actor.workspaceId, actor.membershipId, action, id, JSON.stringify(data)],
  );
}

async function nameFree(tx: Tx, name: string, except: string | null): Promise<void> {
  if (["administrator", "agent"].includes(name.toLowerCase())) {
    throw new DomainError(409, "name_taken", "That name belongs to a built-in role.");
  }
  const taken = await tx.query("SELECT 1 FROM roles WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2", [name, except]);
  if (taken.rowCount) throw new DomainError(409, "name_taken", "There is already a role with that name.");
}

/** Every role in the workspace, the two built-in ones first, with what can be granted. */
export async function listRoles(tx: Tx) {
  const counts = await tx.query<{ admins: number; agents: number }>(
    `SELECT count(*) FILTER (WHERE role = 'admin')::int AS admins,
            count(*) FILTER (WHERE role = 'agent' AND custom_role_id IS NULL)::int AS agents
       FROM staff_memberships WHERE deactivated_at IS NULL`,
  );
  const custom = await tx.query<{ id: string; name: string; description: string | null; permissions: string[]; members: number; updated_at: Date }>(
    `SELECT r.id, r.name, r.description, r.permissions, r.updated_at,
            (SELECT count(*)::int FROM staff_memberships m WHERE m.custom_role_id = r.id AND m.deactivated_at IS NULL) AS members
       FROM roles r ORDER BY lower(r.name)`,
  );
  return {
    built_in: [
      { id: "admin", name: "Administrator", description: "Everything, including people and roles.", permissions: ALL_PERMISSIONS, members: counts.rows[0]!.admins },
      { id: "agent", name: "Agent", description: "Everyday work on the desks they are given.", permissions: AGENT_PERMISSIONS, members: counts.rows[0]!.agents },
    ],
    roles: custom.rows.map((role) => ({ ...role, permissions: knownPermissions(role.permissions) })),
    catalog: PERMISSIONS,
  };
}

export async function createRole(tx: Tx, actor: Actor, input: RoleInput) {
  const count = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM roles");
  if (count.rows[0]!.n >= MAX_ROLES) throw new DomainError(422, "too_many_roles", `A workspace can have ${MAX_ROLES} custom roles.`);
  await nameFree(tx, input.name, null);
  const permissions = knownPermissions(input.permissions);
  const { rows } = await tx.query<{ id: string }>("INSERT INTO roles (workspace_id, name, description, permissions) VALUES ($1, $2, $3, $4) RETURNING id", [
    actor.workspaceId,
    input.name,
    input.description || null,
    permissions,
  ]);
  await audit(tx, actor, "role.created", rows[0]!.id, { name: input.name, permissions });
  return { id: rows[0]!.id };
}

/** Changes a role. Everyone who holds it has the new permissions on their very next request. */
export async function updateRole(tx: Tx, actor: Actor, id: string, input: RoleInput): Promise<void> {
  const before = await tx.query<{ permissions: string[] }>("SELECT permissions FROM roles WHERE id = $1 FOR UPDATE", [id]);
  if (!before.rows[0]) throw notFound();
  await nameFree(tx, input.name, id);
  const permissions = knownPermissions(input.permissions);
  await tx.query("UPDATE roles SET name = $2, description = $3, permissions = $4, updated_at = now() WHERE id = $1", [id, input.name, input.description || null, permissions]);
  const had = new Set(before.rows[0].permissions);
  const has = new Set<string>(permissions);
  await audit(tx, actor, "role.updated", id, {
    name: input.name,
    granted: permissions.filter((permission) => !had.has(permission)),
    withdrawn: [...had].filter((permission) => !has.has(permission)),
  });
}

/** A role someone still holds cannot be deleted: say who moves where first. */
export async function deleteRole(tx: Tx, actor: Actor, id: string): Promise<void> {
  const found = await tx.query<{ name: string }>("SELECT name FROM roles WHERE id = $1 FOR UPDATE", [id]);
  if (!found.rows[0]) throw notFound();
  const held = await tx.query("SELECT 1 FROM staff_memberships WHERE custom_role_id = $1 LIMIT 1", [id]);
  if (held.rowCount) {
    throw new DomainError(409, "role_in_use", "People still have this role. Give them another role first.");
  }
  await tx.query("DELETE FROM roles WHERE id = $1", [id]);
  await audit(tx, actor, "role.deleted", id, { name: found.rows[0].name });
}
