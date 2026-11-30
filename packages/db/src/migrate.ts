import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { runMigrations as installJobQueue } from "graphile-worker";
import pg from "pg";
import { loadRootEnv, requireEnv } from "./index.ts";

// Applies SQL files from ../migrations in name order, each in its own
// transaction, then installs the job queue's schema. Runs as the owner role.

// With --test it migrates the separate database the test suite uses, creating
// it first if it does not exist. Tests never touch the development database,
// so they cannot collide with a running dev server or worker.

loadRootEnv();
const forTests = process.argv.includes("--test");
const connectionString = requireEnv(forTests ? "TEST_DATABASE_OWNER_URL" : "DATABASE_OWNER_URL");
const migrationsDir = resolve(import.meta.dirname, "../migrations");
// Managed databases assign cluster-unique login names. Apply the same narrow
// grants to that login while keeping the local development role as the default.
const roleName = forTests ? "logaxp_app" : process.env.DATABASE_APP_ROLE ?? "logaxp_app";
if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(roleName)) throw new Error("Invalid DATABASE_APP_ROLE identifier.");
const appRole = pg.escapeIdentifier(roleName);

if (forTests) {
  const target = new URL(connectionString);
  const database = target.pathname.slice(1);
  if (!/^[a-z_][a-z0-9_]*$/.test(database)) throw new Error("The test database name must be a plain identifier");
  const maintenance = new URL(connectionString);
  maintenance.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: maintenance.toString() });
  await admin.connect();
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE ${database}`);
      console.log(`created database ${database}`);
    }
  } finally {
    await admin.end();
  }
}

const client = new pg.Client({ connectionString });
await client.connect();

try {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )
  `);

  const applied = new Set(
    (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map((row) => row.name),
  );
  const files = (await readdir(migrationsDir)).filter((file) => file.endsWith(".sql")).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(resolve(migrationsDir, file), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql.replace(/\b(TO|FROM) logaxp_app\b/gi, (_, direction: string) => direction + " " + appRole));
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      console.log(`applied ${file}`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw new Error(`Migration ${file} failed`, { cause: error });
    }
  }

  await installJobQueue({ connectionString });
  // The application role gets no access to the queue's schema. It can add a
  // job through this one function and do nothing else to the queue.
  await client.query(`
    CREATE OR REPLACE FUNCTION enqueue_job(p_identifier text, p_payload json) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
      PERFORM graphile_worker.add_job(p_identifier, p_payload);
    END
    $$;
    REVOKE ALL ON FUNCTION enqueue_job(text, json) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION enqueue_job(text, json) TO ${appRole};

    -- The same, to run no earlier than a given time: a long list of emails goes out steadily instead of all at once.
    CREATE OR REPLACE FUNCTION enqueue_job_at(p_identifier text, p_payload json, p_run_at timestamptz) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
      PERFORM graphile_worker.add_job(p_identifier, p_payload, run_at => p_run_at);
    END
    $$;
    REVOKE ALL ON FUNCTION enqueue_job_at(text, json, timestamptz) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION enqueue_job_at(text, json, timestamptz) TO ${appRole};

    -- The operations console's view of the queue. Job payloads are not
    -- returned: only which workspace a job belongs to, when it names one.
    CREATE OR REPLACE FUNCTION ops_queue_summary()
    RETURNS TABLE (ready bigint, scheduled bigint, running bigint, failed bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
      SELECT count(*) FILTER (WHERE locked_at IS NULL AND attempts < max_attempts AND run_at <= now()),
             count(*) FILTER (WHERE locked_at IS NULL AND attempts < max_attempts AND run_at > now()),
             count(*) FILTER (WHERE locked_at IS NOT NULL),
             count(*) FILTER (WHERE attempts >= max_attempts)
        FROM graphile_worker._private_jobs
    $$;

    CREATE OR REPLACE FUNCTION ops_jobs(p_limit integer)
    RETURNS TABLE (id bigint, task text, attempts integer, max_attempts integer, last_error text,
                   run_at timestamptz, running boolean, created_at timestamptz, workspace_id text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
      SELECT j.id, t.identifier, j.attempts::integer, j.max_attempts::integer, j.last_error,
             j.run_at, j.locked_at IS NOT NULL, j.created_at, j.payload->>'workspaceId'
        FROM graphile_worker._private_jobs j
        JOIN graphile_worker._private_tasks t ON t.id = j.task_id
       WHERE j.attempts > 0 OR j.locked_at IS NOT NULL
       ORDER BY (j.attempts >= j.max_attempts) DESC, j.run_at
       LIMIT p_limit
    $$;

    -- Runs a job again now, with its attempt count cleared.
    CREATE OR REPLACE FUNCTION ops_retry_job(p_id bigint) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path = public, pg_temp
    AS $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM graphile_worker._private_jobs WHERE id = p_id AND locked_at IS NULL) THEN
        RETURN false;
      END IF;
      PERFORM graphile_worker.reschedule_jobs(ARRAY[p_id], run_at := now(), attempts := 0);
      RETURN true;
    END
    $$;

    REVOKE ALL ON FUNCTION ops_queue_summary() FROM PUBLIC;
    REVOKE ALL ON FUNCTION ops_jobs(integer) FROM PUBLIC;
    REVOKE ALL ON FUNCTION ops_retry_job(bigint) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION ops_queue_summary() TO ${appRole};
    GRANT EXECUTE ON FUNCTION ops_jobs(integer) TO ${appRole};
    GRANT EXECUTE ON FUNCTION ops_retry_job(bigint) TO ${appRole};
  `);
  console.log("job queue schema ready");
} finally {
  await client.end();
}
