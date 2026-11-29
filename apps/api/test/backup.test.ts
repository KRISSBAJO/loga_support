import "./env.ts";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { loadRootEnv, requireEnv } from "@logaxp/db";
import { compare, measure, type BackupManifest } from "../../../packages/db/src/backupManifest.ts";

// The restore drill is only worth running if it would notice a bad restore.
// These tests damage a measured database in the ways a restore can go wrong
// and check each one is reported. (The drill itself, with pg_dump and
// pg_restore, is `pnpm backup && pnpm backup:verify`.)
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

let client: pg.Client;
let taken: BackupManifest;

/** A deep copy to damage, typed as what a restore measures. */
const copy = () => structuredClone(taken) as BackupManifest & Required<Pick<BackupManifest, "tables" | "workspaces" | "protection" | "schema">>;

before(async () => {
  client = new pg.Client({ connectionString: requireEnv("DATABASE_OWNER_URL") });
  await client.connect();
  // One snapshot, as a backup takes it, so nothing another test writes meanwhile can differ.
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
  taken = { taken_at: new Date().toISOString(), ...(await measure(client)) };
});

after(async () => {
  await client.query("ROLLBACK").catch(() => undefined);
  await client.end();
});

describe("what a backup measures", () => {
  test("every table there is, not a list someone has to remember to extend", () => {
    for (const table of ["tickets", "messages", "articles", "incidents", "customer_organizations", "automation_rules", "roles", "sso_connections", "audit_log", "schema_migrations"]) {
      assert.ok(table in taken.tables!, `${table} is measured`);
    }
    assert.ok(Object.keys(taken.tables!).length >= 60);
    assert.ok(taken.protection!.forced_tables >= 40, "isolation is part of what is measured");
    assert.match(taken.schema!.latest!, /^\d{4}_/);
  });

  test("each workspace by itself", () => {
    assert.ok(taken.workspaces!.length >= 2);
    const total = taken.workspaces!.reduce((sum, workspace) => sum + (workspace.rows.tickets ?? 0), 0);
    assert.equal(total, taken.tables!.tickets, "the workspaces' requests add up to all of them");
    assert.ok(taken.workspaces!.every((workspace) => !("staff_users" in workspace.rows)), "tables shared by all workspaces are not split");
  });
});

describe("what the drill notices", () => {
  test("a faithful restore has nothing to report", () => {
    assert.deepEqual(compare(taken, copy()), []);
  });

  test("lost rows, a lost table, a lost or altered workspace", () => {
    const fewer = copy();
    fewer.tables.messages = fewer.tables.messages! - 1;
    assert.ok(compare(taken, fewer).some((problem) => /^messages: backed up \d+ rows, restored \d+$/.test(problem)));

    const noTable = copy();
    delete noTable.tables.articles;
    assert.ok(compare(taken, noTable).includes("articles: the table is missing after restore"));

    const busiest = taken.workspaces!.find((workspace) => (workspace.rows.tickets ?? 0) > 0)!;
    const lost = copy();
    lost.workspaces = lost.workspaces.filter((workspace) => workspace.id !== busiest.id);
    assert.ok(compare(taken, lost).includes(`workspace ${busiest.slug}: missing after restore`));

    // The totals still add up, but one company's requests have landed in another's.
    const mixed = copy();
    const [from, to] = [mixed.workspaces.find((workspace) => workspace.id === busiest.id)!, mixed.workspaces.find((workspace) => workspace.id !== busiest.id)!];
    from.rows.tickets! -= 1;
    to.rows.tickets = (to.rows.tickets ?? 0) + 1;
    const problems = compare(taken, mixed);
    assert.ok(problems.some((problem) => problem.startsWith(`workspace ${from.slug}: tickets had`)));
    assert.ok(problems.some((problem) => problem.startsWith(`workspace ${to.slug}: tickets`)));
  });

  test("weaker isolation and a different schema", () => {
    const weaker = copy();
    weaker.protection.forced_tables -= 1;
    weaker.protection.policies -= 1;
    assert.equal(compare(taken, weaker).filter((problem) => problem.startsWith("isolation:")).length, 2);

    const older = copy();
    older.schema = { migrations: older.schema.migrations - 1, latest: "0001_init.sql" };
    assert.ok(compare(taken, older).some((problem) => problem.startsWith("schema:")));
  });

  test("a backup taken before workspaces were measured is still checked on what it recorded", () => {
    const { tables, workspaces, protection, schema, version, ...older } = taken;
    void [tables, workspaces, protection, schema, version];
    const partial: BackupManifest = { ...older, counts: { tickets: taken.tables!.tickets!, messages: taken.tables!.messages! } };
    assert.deepEqual(compare(partial, copy()), []);
    const fewer = copy();
    fewer.tables.tickets = fewer.tables.tickets! - 1;
    assert.equal(compare(partial, fewer).length, 1);
  });
});

describe("against a real database", () => {
  test("one altered message is found, and so is one table left unprotected", async () => {
    const victim = await client.query<{ id: string; slug: string }>(
      "SELECT m.id, w.slug::text AS slug FROM messages m JOIN workspaces w ON w.id = m.workspace_id WHERE m.body IS NOT NULL LIMIT 1",
    );
    assert.equal(victim.rowCount, 1, "the test database holds at least one message");

    await client.query("SAVEPOINT damaged");
    await client.query("UPDATE messages SET body = body || ' (changed)' WHERE id = $1", [victim.rows[0]!.id]);
    const altered = compare(taken, await measure(client));
    assert.ok(altered.includes("message text differs after restore"));
    assert.ok(altered.includes(`workspace ${victim.rows[0]!.slug}: message text differs after restore`), "and it says whose");
    assert.equal(altered.length, 2, "and nothing else is blamed");
    await client.query("ROLLBACK TO SAVEPOINT damaged");

    await client.query("ALTER TABLE tickets NO FORCE ROW LEVEL SECURITY");
    const unprotected = compare(taken, await measure(client));
    assert.equal(unprotected.length, 1);
    assert.match(unprotected[0]!, /^isolation: \d+ tables had forced row-level security, \d+ do after restore$/);
    await client.query("ROLLBACK TO SAVEPOINT damaged");

    assert.deepEqual(compare(taken, await measure(client)), [], "undone, it matches again");
  });
});
