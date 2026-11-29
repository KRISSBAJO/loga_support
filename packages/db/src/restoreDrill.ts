import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { compare, measure, type BackupManifest } from "./backupManifest.ts";
import { loadRootEnv, requireEnv } from "./index.ts";

// The restore drill: proves a backup can be restored, and that what comes back
// is what went in.
//
//   pnpm backup:verify             checks the newest backup
//   pnpm backup:verify -- <dir>    checks a specific one
//
// It restores the dump into a scratch database, measures it the same way the
// backup was measured, compares the two, checks every attachment file against
// its recorded hash, then drops the scratch database. It never touches the
// live database. Exits non-zero if anything differs.

loadRootEnv();
const databaseUrl = requireEnv("DATABASE_OWNER_URL");
const root = resolve(import.meta.dirname, "../../..");
const backupsDir = resolve(root, process.env.BACKUP_DIR ?? ".backups");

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

const given = process.argv.slice(2).find((argument) => !argument.startsWith("-"));
const backup = given ? resolve(given) : await newestBackup();
const manifest = JSON.parse(await readFile(resolve(backup, "manifest.json"), "utf8")) as BackupManifest;

const scratch = `logaxp_restore_check_${randomBytes(4).toString("hex")}`;
const adminUrl = new URL(databaseUrl);
adminUrl.pathname = "/postgres";
const scratchUrl = new URL(databaseUrl);
scratchUrl.pathname = `/${scratch}`;

const problems: string[] = [];
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();

try {
  await admin.query(`CREATE DATABASE ${scratch}`);
  console.log(`Restoring ${backup} into scratch database ${scratch}…`);
  await run("pg_restore", ["--exit-on-error", "--no-owner", `--dbname=${scratchUrl.toString()}`, resolve(backup, "db.dump")]);

  const restored = new pg.Client({ connectionString: scratchUrl.toString() });
  await restored.connect();
  try {
    problems.push(...compare(manifest, await measure(restored)));
    // The restored database must still enforce isolation.
    const forced = await restored.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_class WHERE relname IN ('tickets', 'messages', 'contacts') AND relrowsecurity AND relforcerowsecurity",
    );
    if (forced.rows[0]!.n !== 3) problems.push("row-level security is not forced on the restored tables");
  } finally {
    await restored.end();
  }

  // Every attachment the database knows about must be in the backup, byte for byte.
  let checked = 0;
  for (const attachment of manifest.attachments) {
    const path = resolve(backup, "attachments", attachment.storage_key);
    if (!existsSync(path)) {
      problems.push(`attachment file missing from the backup: ${attachment.storage_key}`);
      continue;
    }
    const hash = createHash("sha256").update(await readFile(path)).digest("hex");
    if (hash !== attachment.sha256) problems.push(`attachment file is corrupt: ${attachment.storage_key}`);
    checked++;
  }

  console.log("");
  console.log(`Backup taken ${manifest.taken_at}`);
  console.log(`  tickets:      ${manifest.counts.tickets}`);
  console.log(`  messages:     ${manifest.counts.messages}`);
  console.log(`  attachments:  ${checked} of ${manifest.attachments.length} files verified`);
} finally {
  await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch((error: unknown) => console.error("could not drop scratch database:", error));
  await admin.end();
}

if (problems.length > 0) {
  console.log("");
  console.log("RESTORE DRILL FAILED");
  for (const problem of problems) console.log(`  - ${problem}`);
  process.exit(1);
}
console.log("");
console.log("RESTORE DRILL PASSED: the restored database matches the backup, and every attachment file is intact.");
