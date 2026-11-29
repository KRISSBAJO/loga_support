import { spawn } from "node:child_process";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { measure, type BackupManifest } from "./backupManifest.ts";
import { loadRootEnv, requireEnv } from "./index.ts";

// Takes a backup: the database, the attachment files, and a manifest saying
// what both should contain. Run `pnpm backup:verify` afterwards to prove the
// backup restores.
//
//   pnpm backup            -> .backups/<timestamp>/{db.dump, attachments/, manifest.json}
//
// Needs pg_dump on the PATH, of the same major version as the server. The
// database URL must be for a role that can read every workspace's rows.
// Scheduling this (nightly, off the machine) is a deployment decision and is
// not set up here.

loadRootEnv();
const databaseUrl = requireEnv("DATABASE_OWNER_URL");
const root = resolve(import.meta.dirname, "../../..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = resolve(root, process.env.BACKUP_DIR ?? ".backups", stamp);
const attachmentsDir = resolve(root, process.env.ATTACHMENTS_DIR ?? ".data/attachments");

function run(command: string, args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", (error) => fail(new Error(`Could not run ${command}. Is PostgreSQL's client installed and on the PATH? (${error.message})`)));
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} exited with code ${code}`))));
  });
}

await mkdir(target, { recursive: true });
const client = new pg.Client({ connectionString: databaseUrl });
await client.connect();

try {
  // The manifest and the dump are read from the same snapshot, so they
  // describe exactly the same data even while the system is in use.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const snapshot = await client.query<{ id: string }>("SELECT pg_export_snapshot() AS id");
  const manifest: BackupManifest = { taken_at: new Date().toISOString(), ...(await measure(client)) };

  await run("pg_dump", ["--format=custom", `--snapshot=${snapshot.rows[0]!.id}`, `--file=${resolve(target, "db.dump")}`, `--dbname=${databaseUrl}`]);
  await client.query("COMMIT");

  // Attachment files are written once and never changed, so copying them
  // after the dump is safe. One erased in between shows up in the drill.
  if (existsSync(attachmentsDir)) await cp(attachmentsDir, resolve(target, "attachments"), { recursive: true });
  else await mkdir(resolve(target, "attachments"), { recursive: true });

  await writeFile(resolve(target, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`Backup written to ${target}`);
  console.log(`  ${manifest.counts.tickets} tickets, ${manifest.counts.messages} messages, ${manifest.attachments.length} attachment files`);
} finally {
  await client.end();
}
