import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requireAdministrator } from "../lib/permissions.ts";
import { hashPassword, hashToken, randomToken } from "../lib/secrets.ts";

// Directory sync: the SCIM 2.0 endpoints a company's identity provider calls
// to add people to the team and take them off it, and the settings for the
// token it calls them with.
//
// The provider can add agents, rename them, remove them and restore them. It
// cannot make anyone an administrator, and it cannot remove the last one, so
// a mistake in a directory cannot lock a workspace out of its own settings.

const USER = "urn:ietf:params:scim:schemas:core:2.0:User";
const LIST = "urn:ietf:params:scim:api:messages:2.0:ListResponse";
const ERROR = "urn:ietf:params:scim:api:messages:2.0:Error";
const PATCH = "urn:ietf:params:scim:api:messages:2.0:PatchOp";
const SCIM_JSON = "application/scim+json";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A refusal in the shape the SCIM standard gives errors. */
class ScimError extends Error {
  readonly status: number;
  readonly scimType: string | undefined;
  constructor(status: number, detail: string, scimType?: string) {
    super(detail);
    this.status = status;
    this.scimType = scimType;
  }
}
const noSuchUser = () => new ScimError(404, "There is no such user.");

interface Member {
  id: string;
  email: string;
  display_name: string;
  active: boolean;
  external_id: string | null;
  role: string;
  created_at: Date;
}

export const scimBase = (config: Config) => `${config.webOrigin.replace(/\/+$/, "")}/v1/scim/v2`;

function resource(member: Member, base: string) {
  const [given, ...rest] = member.display_name.split(" ");
  return {
    schemas: [USER],
    id: member.id,
    ...(member.external_id ? { externalId: member.external_id } : {}),
    userName: member.email,
    displayName: member.display_name,
    name: { formatted: member.display_name, givenName: given ?? "", familyName: rest.join(" ") },
    emails: [{ value: member.email, primary: true, type: "work" }],
    active: member.active,
    meta: { resourceType: "User", created: member.created_at.toISOString(), location: `${base}/Users/${member.id}` },
  };
}

const members = async (tx: Tx) => (await tx.query<Member>("SELECT * FROM scim_members() ORDER BY created_at, id")).rows;
const member = async (tx: Tx, id: string) => (UUID.test(id) ? ((await tx.query<Member>("SELECT * FROM scim_members() WHERE id = $1", [id])).rows[0] ?? null) : null);

/** What the provider sent as the person's name: the display name, or the parts of one. */
function nameFrom(body: { displayName?: unknown; name?: { formatted?: unknown; givenName?: unknown; familyName?: unknown } | undefined }): string | null {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const joined = [text(body.name?.givenName), text(body.name?.familyName)].filter(Boolean).join(" ");
  return (text(body.displayName) || text(body.name?.formatted) || joined).slice(0, 80) || null;
}

/** Providers send true, "true", "True" and their opposites. */
function flag(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string" && /^(true|false)$/i.test(value)) return value.toLowerCase() === "true";
  return undefined;
}

async function audit(tx: Tx, workspaceId: string, action: string, memberId: string) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'system', NULL, $2, 'staff_membership', $3, '{"by": "directory sync"}')`,
    [workspaceId, action, memberId],
  );
}

/** Applies what the provider says about one person: their name, and whether they are still on the team. */
async function apply(tx: Tx, workspaceId: string, id: string, change: { name?: string | null; active?: boolean | undefined; externalId?: string | null | undefined }): Promise<void> {
  const found = await tx.query<{ role: string; deactivated_at: Date | null }>("SELECT role, deactivated_at FROM staff_memberships WHERE id = $1 AND NOT demo_visitor FOR UPDATE", [id]);
  const current = found.rows[0];
  if (!current) throw noSuchUser();

  if (change.name) await tx.query("UPDATE staff_memberships SET display_name = $2 WHERE id = $1", [id, change.name]);
  if (change.externalId !== undefined) await tx.query("UPDATE staff_memberships SET scim_external_id = $2 WHERE id = $1", [id, change.externalId]);

  if (change.active === false && current.deactivated_at === null) {
    if (current.role === "admin") {
      const others = await tx.query("SELECT 1 FROM staff_memberships WHERE role = 'admin' AND deactivated_at IS NULL AND id <> $1 LIMIT 1", [id]);
      if (others.rowCount === 0) throw new ScimError(400, "This is the workspace's last administrator and cannot be removed by the directory.", "mutability");
    }
    await tx.query("UPDATE staff_memberships SET deactivated_at = now() WHERE id = $1", [id]);
    // Signed out everywhere now, not when their session would have run out.
    await tx.query("UPDATE staff_sessions SET revoked_at = now() WHERE workspace_id = $1 AND membership_id = $2 AND revoked_at IS NULL", [workspaceId, id]);
    await tx.query("DELETE FROM team_memberships WHERE membership_id = $1", [id]);
    await audit(tx, workspaceId, "member.removed", id);
  }
  if (change.active === true && current.deactivated_at !== null) {
    await tx.query("UPDATE staff_memberships SET deactivated_at = NULL WHERE id = $1", [id]);
    await audit(tx, workspaceId, "member.restored", id);
  }
}

const userBody = z.object({
  userName: z.string().trim().max(254).optional(),
  externalId: z.string().max(255).nullable().optional(),
  displayName: z.string().max(300).optional(),
  name: z.object({ formatted: z.string().max(300).optional(), givenName: z.string().max(150).optional(), familyName: z.string().max(150).optional() }).optional(),
  emails: z.array(z.object({ value: z.string().max(254), primary: z.boolean().optional() })).max(20).optional(),
  active: z.union([z.boolean(), z.string()]).optional(),
});
const patchBody = z.object({
  schemas: z.array(z.string()).optional(),
  Operations: z.array(z.object({ op: z.string(), path: z.string().optional(), value: z.unknown().optional() })).min(1).max(50),
});
const listQuery = z.object({
  filter: z.string().max(400).optional(),
  startIndex: z.coerce.number().int().optional(),
  count: z.coerce.number().int().optional(),
});

declare module "fastify" {
  interface FastifyRequest {
    scimWorkspaceId?: string;
  }
}

export function registerScimApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const base = scimBase(config);

  void app.register(
    async (scim) => {
      // Providers send their own JSON type.
      scim.addContentTypeParser(SCIM_JSON, { parseAs: "string" }, (_request, body, done) => {
        try {
          done(null, body === "" ? {} : JSON.parse(body as string));
        } catch {
          done(new ScimError(400, "The request body is not valid JSON.", "invalidSyntax"), undefined);
        }
      });

      scim.setErrorHandler((error, request, reply) => {
        const known = error instanceof ScimError;
        const status = known ? error.status : error instanceof z.ZodError ? 400 : ((error as { statusCode?: number }).statusCode ?? 500);
        if (status >= 500) request.log.error(error);
        return reply
          .code(status)
          .type(SCIM_JSON)
          .send({
            schemas: [ERROR],
            status: String(status),
            ...(known && error.scimType ? { scimType: error.scimType } : error instanceof z.ZodError ? { scimType: "invalidValue" } : {}),
            detail: known ? error.message : status === 400 ? "The request is not valid." : status === 429 ? "Too many requests." : status >= 500 ? "Something went wrong." : (error as Error).message,
          });
      });

      // The token alone says which workspace this is.
      scim.addHook("preHandler", async (request: FastifyRequest) => {
        const header = request.headers.authorization;
        const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
        const found = token ? await pool.query<{ id: string | null }>("SELECT resolve_scim_token($1) AS id", [hashToken(token)]) : null;
        const workspaceId = found?.rows[0]?.id;
        if (!workspaceId) throw new ScimError(401, "The token is missing or not valid.");
        request.scimWorkspaceId = workspaceId;
      });

      const inWorkspace = <T>(request: FastifyRequest, work: (tx: Tx, workspaceId: string) => Promise<T>) =>
        withWorkspace(pool, request.scimWorkspaceId!, (tx) => work(tx, request.scimWorkspaceId!), { unscoped: true });
      const send = (reply: FastifyReply, status: number, body: unknown) => reply.code(status).type(SCIM_JSON).send(body);

      scim.get("/ServiceProviderConfig", async (_request, reply) =>
        send(reply, 200, {
          schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
          patch: { supported: true },
          bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
          filter: { supported: true, maxResults: 200 },
          changePassword: { supported: false },
          sort: { supported: false },
          etag: { supported: false },
          authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "The token from Settings, Single sign-on, Directory sync." }],
        }),
      );
      scim.get("/ResourceTypes", async (_request, reply) =>
        send(reply, 200, {
          schemas: [LIST],
          totalResults: 1,
          Resources: [{ schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "User", name: "User", endpoint: "/Users", schema: USER }],
        }),
      );
      // There are no groups here: roles and queues are set in the workspace. Providers that look are told there are none.
      scim.get("/Groups", async (_request, reply) => send(reply, 200, { schemas: [LIST], totalResults: 0, startIndex: 1, itemsPerPage: 0, Resources: [] }));

      scim.get("/Users", async (request, reply) => {
        const query = listQuery.parse(request.query);
        let wanted: ((entry: Member) => boolean) | null = null;
        if (query.filter) {
          // What providers ask: is this person here already?
          const match = /^\s*(userName|externalId|emails(?:\.value|\[type eq "work"\]\.value)?)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i.exec(query.filter);
          if (!match) throw new ScimError(400, 'Only filters of the form userName eq "…" and externalId eq "…" are supported.', "invalidFilter");
          const value = match[2]!.replace(/\\(.)/g, "$1");
          wanted = match[1]!.toLowerCase() === "externalid" ? (entry) => entry.external_id === value : (entry) => entry.email.toLowerCase() === value.toLowerCase();
        }
        const all = (await inWorkspace(request, (tx) => members(tx))).filter((entry) => !wanted || wanted(entry));
        const start = Math.max(1, query.startIndex ?? 1);
        const count = Math.min(200, Math.max(0, query.count ?? 100));
        const page = all.slice(start - 1, start - 1 + count);
        return send(reply, 200, { schemas: [LIST], totalResults: all.length, startIndex: start, itemsPerPage: page.length, Resources: page.map((entry) => resource(entry, base)) });
      });

      scim.get("/Users/:id", async (request, reply) => {
        const found = await inWorkspace(request, (tx) => member(tx, (request.params as { id: string }).id));
        if (!found) throw noSuchUser();
        return send(reply, 200, resource(found, base));
      });

      scim.post("/Users", async (request, reply) => {
        const body = userBody.parse(request.body);
        const email = (body.userName && EMAIL.test(body.userName) ? body.userName : (body.emails?.find((entry) => entry.primary) ?? body.emails?.[0])?.value ?? "").trim().toLowerCase();
        if (!EMAIL.test(email)) throw new ScimError(400, "userName must be the person's work email address.", "invalidValue");
        const name = nameFrom(body) ?? email.split("@")[0]!;
        // A password nobody knows, as for anyone who arrives through single sign-on.
        const unusable = await hashPassword(randomToken(32));
        const created = await inWorkspace(request, async (tx, workspaceId) => {
          const made = await tx.query<{ membership_id: string; outcome: string }>("SELECT * FROM scim_provision($1, $2, $3, $4)", [email, name, unusable, body.externalId ?? null]);
          const row = made.rows[0]!;
          if (row.outcome === "exists") throw new ScimError(409, "Someone with that email address is already on the team.", "uniqueness");
          // Assigned but switched off in the directory: on the team's list, and not able to sign in.
          if (flag(body.active) === false) await apply(tx, workspaceId, row.membership_id, { active: false });
          return (await member(tx, row.membership_id))!;
        });
        return send(reply.header("location", `${base}/Users/${created.id}`), 201, resource(created, base));
      });

      scim.put("/Users/:id", async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = userBody.parse(request.body);
        const updated = await inWorkspace(request, async (tx, workspaceId) => {
          const before = await member(tx, id);
          if (!before) throw noSuchUser();
          if (body.userName && body.userName.trim().toLowerCase() !== before.email.toLowerCase()) {
            throw new ScimError(400, "An email address cannot be changed by the directory. Remove the person and add them with the new address.", "mutability");
          }
          await apply(tx, workspaceId, id, { name: nameFrom(body), active: flag(body.active), externalId: body.externalId });
          return (await member(tx, id))!;
        });
        return send(reply, 200, resource(updated, base));
      });

      scim.patch("/Users/:id", async (request, reply) => {
        const { id } = request.params as { id: string };
        const body = patchBody.parse(request.body);
        if (body.schemas && !body.schemas.includes(PATCH)) throw new ScimError(400, "This is not a SCIM patch.", "invalidSyntax");
        const change: { name?: string | null; active?: boolean | undefined; externalId?: string | null | undefined } = {};
        const take = (path: string, value: unknown) => {
          const key = path.toLowerCase();
          if (key === "active") change.active = flag(value);
          else if (key === "displayname" || key === "name.formatted") change.name = typeof value === "string" ? value.trim().slice(0, 80) || null : null;
          else if (key === "externalid") change.externalId = typeof value === "string" ? value : null;
          else if (key === "username") throw new ScimError(400, "An email address cannot be changed by the directory.", "mutability");
          // Anything else a provider keeps (title, department, phone) is not kept here, and is let pass.
        };
        for (const operation of body.Operations) {
          const op = operation.op.toLowerCase();
          if (op !== "replace" && op !== "add") {
            if (op === "remove") continue;
            throw new ScimError(400, `The operation "${operation.op}" is not supported.`, "invalidSyntax");
          }
          if (operation.path) take(operation.path, operation.value);
          else if (operation.value && typeof operation.value === "object") {
            for (const [path, value] of Object.entries(operation.value as Record<string, unknown>)) {
              if (path === "name" && value && typeof value === "object") change.name = nameFrom({ name: value as Record<string, unknown> }) ?? change.name ?? null;
              else take(path, value);
            }
          }
        }
        const updated = await inWorkspace(request, async (tx, workspaceId) => {
          await apply(tx, workspaceId, UUID.test(id) ? id : "00000000-0000-0000-0000-000000000000", change);
          return (await member(tx, id))!;
        });
        return send(reply, 200, resource(updated, base));
      });

      // Deleting a person takes them off the team. What they wrote stays, under their name, as when an administrator removes them.
      scim.delete("/Users/:id", async (request, reply) => {
        const { id } = request.params as { id: string };
        await inWorkspace(request, async (tx, workspaceId) => {
          if (!(await member(tx, id))) throw noSuchUser();
          await apply(tx, workspaceId, id, { active: false });
        });
        return reply.code(204).send();
      });
    },
    { prefix: "/v1/scim/v2" },
  );

  // ---- Settings: administrators only, like everything else about who can get in ----
  const adminOnly = { preHandler: [requireStaff(pool, config), requireAdministrator] };
  const whole = { unscoped: true };
  const overview = async (tx: Tx) => {
    const { rows } = await tx.query<{ created_at: Date; last_used_at: Date | null; managed: number }>(
      `SELECT t.created_at, t.last_used_at, (SELECT count(*)::int FROM staff_memberships m WHERE m.scim_managed AND m.deactivated_at IS NULL) AS managed
         FROM scim_tokens t`,
    );
    return { base_url: base, token: rows[0] ? { created_at: rows[0].created_at, last_used_at: rows[0].last_used_at } : null, managed: rows[0]?.managed ?? 0 };
  };

  app.get("/v1/admin/scim", adminOnly, (request) => withWorkspace(pool, request.staff!.workspaceId, overview, whole));

  /** Makes the token, or a new one in place of the old. It is shown this once. */
  app.post("/v1/admin/scim/token", adminOnly, async (request) => {
    const staff = request.staff!;
    const token = `lxp_scim_${randomToken(32)}`;
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const replaced = await tx.query(
          `INSERT INTO scim_tokens (workspace_id, token_hash, created_by) VALUES ($1, $2, $3)
           ON CONFLICT (workspace_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_by = EXCLUDED.created_by, created_at = now(), last_used_at = NULL
           RETURNING (xmax <> 0) AS replaced`,
          [staff.workspaceId, hashToken(token), staff.membershipId],
        );
        await tx.query(
          `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
           VALUES ($1, 'staff', $2, $3, 'workspace', $1)`,
          [staff.workspaceId, staff.membershipId, replaced.rows[0]?.replaced ? "scim.token_replaced" : "scim.enabled"],
        );
        return { ...(await overview(tx)), secret: token };
      },
      whole,
    );
  });

  app.delete("/v1/admin/scim", adminOnly, async (request, reply) => {
    const staff = request.staff!;
    await withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const removed = await tx.query("DELETE FROM scim_tokens");
        if (removed.rowCount) {
          await tx.query(
            `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
             VALUES ($1, 'staff', $2, 'scim.disabled', 'workspace', $1)`,
            [staff.workspaceId, staff.membershipId],
          );
        }
      },
      whole,
    );
    return reply.code(204).send();
  });
}
