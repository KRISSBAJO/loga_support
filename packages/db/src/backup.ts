import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import pg from "pg";
import { measure, type BackupManifest } from "./backupManifest.ts";
import { createObjectStore, loadRootEnv, requireEnv } from "./index.ts";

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
//
// Two things a backup does NOT hold, and a recovery needs: the SECRETS_KEY
// (without it the stored signing secrets and provider secrets cannot be
// opened) and the rest of the environment. Keep those somewhere of their own.

loadRootEnv();
const databaseUrl = requireEnv("DATABASE_OWNER_URL");
const root = resolve(import.meta.dirname, "../../..");
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = resolve(root, process.env.BACKUP_DIR ?? ".backups", stamp);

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
  const manifest: BackupManifest = { taken_at: new Date().toISOString(), ...(await measure(client)), missing_files: [] };

  await run("pg_dump", ["--format=custom", `--snapshot=${snapshot.rows[0]!.id}`, `--file=${resolve(target, "db.dump")}`, `--dbname=${databaseUrl}`]);
  await client.query("COMMIT");

  // The files come from wherever the application keeps them, by the same door
  // the application reads them through, so this works for local disk and for
  // object storage alike. (It used to copy a local folder, which silently
  // missed every file once storage moved off the machine.) Each one is checked
  // against the hash recorded when it was uploaded. Files are written once and
  // never changed, so fetching them after the dump is safe.
  const store = createObjectStore();
  for (const attachment of manifest.attachments) {
    try {
      const bytes = await store.get(attachment.storage_key);
      if (createHash("sha256").update(bytes).digest("hex") !== attachment.sha256) throw new Error("its bytes do not match the recorded hash");
      const path = resolve(target, "attachments", attachment.storage_key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, bytes);
    } catch (error) {
      manifest.missing_files!.push(attachment.storage_key);
      console.error(`  could not back up file ${attachment.storage_key}: ${error instanceof Error ? error.message : error}`);
    }
  }
  await mkdir(resolve(target, "attachments"), { recursive: true });

  await writeFile(resolve(target, "manifest.json"), JSON.stringify(manifest, null, 2));
  const saved = manifest.attachments.length - manifest.missing_files!.length;
  console.log(`Backup written to ${target}`);
  console.log(`  ${Object.keys(manifest.tables ?? {}).length} tables, ${manifest.workspaces?.length ?? 0} workspaces, ${manifest.counts.tickets} requests, ${manifest.counts.messages} messages`);
  console.log(`  ${saved} of ${manifest.attachments.length} attachment files`);
  if (manifest.missing_files!.length > 0) {
    console.error(`BACKUP INCOMPLETE: ${manifest.missing_files!.length} file(s) could not be saved. The database part is whole.`);
    process.exitCode = 1;
  }
} finally {
  await client.end();
}
