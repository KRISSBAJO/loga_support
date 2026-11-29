import { createPool, loadRootEnv, mintPortalLoginToken, requireEnv, withWorkspace } from "./index.ts";

// Development only: prints a one-time sign-in link for an employee, for when
// no worker is running to email it.
//   pnpm --filter @logaxp/db exec tsx src/devPortalLink.ts omoshow tunde@omoshow.test [/approvals]

loadRootEnv();
const [slug, email, next = "/"] = process.argv.slice(2);
if (!slug || !email) throw new Error("Usage: devPortalLink.ts <workspace slug> <employee email> [path]");

const owner = createPool(requireEnv("DATABASE_OWNER_URL"));
const app = createPool(requireEnv("DATABASE_APP_URL"));
try {
  const found = await owner.query<{ workspace_id: string; contact_id: string }>(
    `SELECT w.id AS workspace_id, c.id AS contact_id
       FROM workspaces w
       JOIN contacts c ON c.workspace_id = w.id AND c.email = $2
       JOIN employees e ON e.contact_id = c.id AND e.deactivated_at IS NULL
      WHERE w.slug = $1`,
    [slug, email.toLowerCase()],
  );
  const row = found.rows[0];
  if (!row) throw new Error("No such employee in that workspace.");
  const token = await withWorkspace(app, row.workspace_id, (tx) => mintPortalLoginToken(tx, row.workspace_id, row.contact_id, 15));
  const domain = process.env.EMPLOYEE_PORTAL_BASE_DOMAIN ?? "team.localhost:4301";
  const scheme = process.env.PORTAL_SCHEME ?? "http";
  console.log(`${scheme}://${slug}.${domain}/sign-in#${new URLSearchParams({ token, next }).toString()}`);
} finally {
  await app.end();
  await owner.end();
}
