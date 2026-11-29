import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { compare, measure, type BackupManifest } from "./backupManifest.ts";
import { decryptSecret, loadRootEnv, requireEnv } from "./index.ts";

// The restore drill: proves a backup can be restored, that what comes back is
// what went in, and that it comes back within the time the business has said
// it can be without it.
//
//   pnpm backup:verify             checks the newest backup
//   pnpm backup:verify -- <dir>    checks a specific one
//
// It restores the dump into a scratch database and then checks, in order:
//   1. every table, and every workspace one by one, against the manifest;
//   2. that isolation survived: the same tables are protected, and the
//      application's own database role still sees one workspace at a time;
//   3. that the secrets key in use opens the secrets in the backup;
//   4. every attachment file against its recorded hash;
//   5. how long the restore took, against RECOVERY_TARGET_MINUTES (30).
// It writes drill-report.json beside the backup, drops the scratch database,
// and never touches the live one. Exits non-zero if anything differs or the
// target is missed.

loadRootEnv();
const databaseUrl = requireEnv("DATABASE_OWNER_URL");
const root = resolve(import.meta.dirname, "../../..");
const backupsDir = resolve(root, process.env.BACKUP_DIR ?? ".backups");
const targetMinutes = Number(process.env.RECOVERY_TARGET_MINUTES ?? 30);

async function newestBackup(): Promise<string> {
  const entries = existsSync(backupsDir) ? (await readdir(backupsDir)).sort() : [];
  const newest = entries.at(-1);
  if (!newest) throw new Error(`No backups found in ${backupsDir}. Run pnpm backup first.`);
  return resolve(backupsDir, newest);
}

function run(command: string, args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", (error) => fail(new Error(`Could not run ${command}. Is PostgreSQL's client installed and on the PATH? (${error.message})`)));
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} exited with code ${code}`))));
  });
}

const seconds = (from: number) => Math.round((Date.now() - from) / 100) / 10;

const given = process.argv.slice(2).find((argument) => !argument.startsWith("-"));
const backup = given ? resolve(given) : await newestBackup();
const manifest = JSON.parse(await readFile(resolve(backup, "manifest.json"), "utf8")) as BackupManifest;

const scratch = `logaxp_restore_check_${randomBytes(4).toString("hex")}`;
const adminUrl = new URL(databaseUrl);
adminUrl.pathname = "/postgres";
const scratchUrl = new URL(databaseUrl);
scratchUrl.pathname = `/${scratch}`;

const problems: string[] = [];
const notes: string[] = [];
const timings = { restore_seconds: 0, verify_seconds: 0 };
let isolationChecked = 0;
let secretsChecked = 0;
let filesChecked = 0;

const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();

try {
  await admin.query(`CREATE DATABASE ${scratch}`);
  console.log(`Restoring ${backup} into scratch database ${scratch}…`);
  const restoreStarted = Date.now();
  await run("pg_restore", ["--exit-on-error", "--no-owner", `--dbname=${scratchUrl.toString()}`, resolve(backup, "db.dump")]);
  timings.restore_seconds = seconds(restoreStarted);

  const verifyStarted = Date.now();
  const restored = new pg.Client({ connectionString: scratchUrl.toString() });
  await restored.connect();
  try {
    // 1. Every table and every workspace.
    problems.push(...compare(manifest, await measure(restored)));

    // 3. The secrets in the backup are only as good as the key that opens them.
    const secrets = await restored.query<{ secret_ciphertext: string }>("SELECT secret_ciphertext FROM app_credentials WHERE secret_ciphertext IS NOT NULL LIMIT 5");
    const key = process.env.SECRETS_KEY;
    if (secrets.rows.length === 0) notes.push("no stored secrets to open");
    else if (!key) problems.push("SECRETS_KEY is not set, so the secrets in this backup cannot be opened");
    else {
      for (const row of secrets.rows) {
        try {
          decryptSecret(row.secret_ciphertext, key);
          secretsChecked += 1;
        } catch {
          problems.push("the SECRETS_KEY in use does not open a secret stored in this backup: signing secrets and provider secrets would be lost");
          break;
        }
      }
    }
  } finally {
    await restored.end();
  }

  // 2. Isolation, as the application itself would meet it: its own role, one workspace at a time.
  const appUrl = process.env.DATABASE_APP_URL;
  const workspaces = manifest.workspaces ?? [];
  if (!appUrl) notes.push("DATABASE_APP_URL is not set, so isolation was checked from the catalogue only");
  else if (workspaces.length === 0) notes.push("no workspaces to check isolation with");
  else {
    const asApp = new URL(appUrl);
    asApp.pathname = `/${scratch}`;
    const app = new pg.Client({ connectionString: asApp.toString() });
    try {
      await app.connect();
      const unscoped = await app.query<{ n: number }>("SELECT (SELECT count(*) FROM tickets)::int + (SELECT count(*) FROM messages)::int + (SELECT count(*) FROM contacts)::int AS n");
      if (unscoped.rows[0]!.n !== 0) problems.push(`isolation: with no workspace chosen, the application role can read ${unscoped.rows[0]!.n} rows`);
      for (const workspace of workspaces) {
        await app.query("BEGIN");
        await app.query("SELECT set_config('app.workspace_id', $1, true)", [workspace.id]);
        const seen = await app.query<{ tickets: number; others: number }>(
          "SELECT count(*)::int AS tickets, count(*) FILTER (WHERE workspace_id::text <> $1)::int AS others FROM tickets",
          [workspace.id],
        );
        await app.query("ROLLBACK");
        const expected = workspace.rows.tickets ?? 0;
        if (seen.rows[0]!.others !== 0) problems.push(`isolation: inside ${workspace.slug}, the application role can read ${seen.rows[0]!.others} of another workspace's requests`);
        if (seen.rows[0]!.tickets !== expected) problems.push(`isolation: inside ${workspace.slug}, the application role sees ${seen.rows[0]!.tickets} requests, not its ${expected}`);
        isolationChecked += 1;
      }
    } catch (error) {
      problems.push(`the application role could not use the restored database: ${error instanceof Error ? error.message : error}`);
    } finally {
      await app.end().catch(() => undefined);
    }
  }

  // 4. Every attachment the database knows about must be in the backup, byte for byte.
  for (const attachment of manifest.attachments) {
    const path = resolve(backup, "attachments", attachment.storage_key);
    if (!existsSync(path)) {
      problems.push(`attachment file missing from the backup: ${attachment.storage_key}`);
      continue;
    }
    const hash = createHash("sha256").update(await readFile(path)).digest("hex");
    if (hash !== attachment.sha256) problems.push(`attachment file is corrupt: ${attachment.storage_key}`);
    else filesChecked++;
  }
  timings.verify_seconds = seconds(verifyStarted);
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch((error: unknown) => console.error("could not drop scratch database:", error));
  await admin.end();
}

// 5. Within the stated target. The restore itself is what a real recovery waits for.
const totalMinutes = (timings.restore_seconds + timings.verify_seconds) / 60;
if (totalMinutes > targetMinutes) {
  problems.push(`took ${totalMinutes.toFixed(1)} minutes to restore and verify; the target is ${targetMinutes}`);
}
const ageHours = Math.round(((Date.now() - Date.parse(manifest.taken_at)) / 3_600_000) * 10) / 10;

const report = {
  drilled_at: new Date().toISOString(),
  backup,
  backup_taken_at: manifest.taken_at,
  /** How much work a recovery from this backup would lose: everything since it was taken. */
  backup_age_hours: ageHours,
  target_minutes: targetMinutes,
  ...timings,
  tables: Object.keys(manifest.tables ?? manifest.counts).length,
  workspaces: manifest.workspaces?.length ?? null,
  workspaces_isolation_checked: isolationChecked,
  secrets_opened: secretsChecked,
  files_verified: filesChecked,
  files_expected: manifest.attachments.length,
  passed: problems.length === 0,
  problems,
  notes,
};
await writeFile(resolve(backup, "drill-report.json"), JSON.stringify(report, null, 2));

console.log("");
console.log(`Backup taken ${manifest.taken_at} (${ageHours} hours ago)`);
console.log(`  tables compared:        ${report.tables}`);
console.log(`  workspaces compared:    ${report.workspaces ?? "not recorded in this older backup"}`);
console.log(`  isolation checked in:   ${isolationChecked} workspace(s), as the application's own role`);
console.log(`  stored secrets opened:  ${secretsChecked}`);
console.log(`  attachment files:       ${filesChecked} of ${manifest.attachments.length} verified`);
console.log(`  restore took:           ${timings.restore_seconds} s; verifying took ${timings.verify_seconds} s (target ${targetMinutes} minutes)`);
for (const note of notes) console.log(`  note: ${note}`);

if (problems.length > 0) {
  console.log("");
  console.log("RESTORE DRILL FAILED");
  for (const problem of problems) console.log(`  - ${problem}`);
  process.exit(1);
}
console.log("");
console.log("RESTORE DRILL PASSED: every table and workspace matches the backup, isolation holds, the secrets open, every file is intact, and it was within the target.");
