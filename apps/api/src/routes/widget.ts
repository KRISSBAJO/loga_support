import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { requirePermission } from "../lib/permissions.ts";

// Which sites may show the workspace's help center inside their own pages
// (the widget). With no list, any site may, as before. The help center reads
// the list and refuses to draw itself inside a page that is not on it, which
// is what stops someone else's site passing your help center off as theirs.

const sitesBody = z.object({ sites: z.array(z.string().min(1).max(300)).max(20).nullable() });

/** A site as an origin (scheme, host, port), or a refusal that says what is wrong with it. */
export function cleanSite(raw: string): string {
  const typed = raw.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`);
  } catch {
    throw new DomainError(422, "invalid_site", `"${typed}" is not a site address. It should look like https://www.example.com.`);
  }
  const local = url.hostname === "localhost" || url.hostname.endsWith(".localhost") || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new DomainError(422, "invalid_site", `"${typed}" must be an https address.`);
  }
  if (!url.hostname.includes(".") && !local) {
    throw new DomainError(422, "invalid_site", `"${typed}" is not a site address. It should look like https://www.example.com.`);
  }
  return url.origin;
}

const sites = async (tx: Tx) => ({ sites: (await tx.query<{ sites: string[] | null }>("SELECT widget_origins AS sites FROM workspaces")).rows[0]!.sites });

export function registerWidgetApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const guarded = { preHandler: [requireStaff(pool, config), requirePermission("settings.manage")] };
  const whole = { unscoped: true };

  app.get("/v1/admin/widget", guarded, (request) => withWorkspace(pool, request.staff!.workspaceId, sites, whole));

  app.put("/v1/admin/widget", guarded, async (request) => {
    const body = sitesBody.parse(request.body);
    const staff = request.staff!;
    // An empty list would shut the widget everywhere; that is "any site" switched off by mistake, so it is refused.
    if (body.sites && body.sites.length === 0) {
      throw new DomainError(422, "invalid_site", "List at least one site, or allow any site.");
    }
    const cleaned = body.sites && [...new Set(body.sites.map(cleanSite))];
    return withWorkspace(
      pool,
      staff.workspaceId,
      async (tx) => {
        const before = await sites(tx);
        if (JSON.stringify(before.sites) !== JSON.stringify(cleaned)) {
          await tx.query("UPDATE workspaces SET widget_origins = $1", [cleaned]);
          await tx.query(
            `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
             VALUES ($1, 'staff', $2, 'widget.updated', 'workspace', $1, $3)`,
            [staff.workspaceId, staff.membershipId, JSON.stringify({ sites: cleaned ?? "any" })],
          );
        }
        return sites(tx);
      },
      whole,
    );
  });
}
