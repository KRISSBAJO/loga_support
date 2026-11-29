import { createPool, loadRootEnv, requireEnv } from "./index.ts";

// Development tool. Moves one workspace's trial end by a number of days, to
// see what the product does when a trial is about to end or has ended.
//
//   pnpm --filter @logaxp/db exec tsx src/shiftTrial.ts omoshow -15
//   pnpm --filter @logaxp/db exec tsx src/shiftTrial.ts omoshow 15     (puts it back)

loadRootEnv();
const [slug, days] = [process.argv[2], Number(process.argv[3])];
if (!slug || !Number.isFinite(days)) throw new Error("Usage: shiftTrial <workspace slug> <days, may be negative>");

const pool = createPool(requireEnv("DATABASE_OWNER_URL"));
try {
  const { rows } = await pool.query<{ trial_ends_at: Date; status: string }>(
    `UPDATE billing_accounts SET trial_ends_at = trial_ends_at + make_interval(days => $2)
      WHERE workspace_id = (SELECT id FROM workspaces WHERE slug = $1)
  RETURNING trial_ends_at, status`,
    [slug, days],
  );
  if (!rows[0]) throw new Error(`No billing record for workspace "${slug}". Open its Billing screen once first.`);
  console.log(`${slug}: trial now ends ${rows[0].trial_ends_at.toISOString()} (status ${rows[0].status})`);
} finally {
  await pool.end();
}
