import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import pg from "pg";
import { createPool, loadRootEnv, requireEnv, type DeliverNotificationPayload } from "@logaxp/db";
import { deliverNotification } from "../../../worker/src/deliverNotification.ts";
import { loadConfig } from "../config.ts";
import { provisionWorkspace } from "../provision.ts";

// The load test: how much this build handles, and what each request costs.
//
//   pnpm load:test                              3,000 requests created, the rest in proportion
//   pnpm load:test -- --requests 20000 --concurrency 64
//   pnpm load:test -- --keep                    leaves the scratch database, to look at its queries afterwards
//
// It makes a scratch database, migrates it, starts the real API in a process
// of its own on a local port and drives it over HTTP, as a connected
// application and an agent would. The API has its own process so that the
// test's own work is not counted against it. It never touches the development or test databases, sends no email
// (delivery is run against a transport that discards), and drops the scratch
// database when it finishes.
//
// What it reports for each kind of request: how many a second, how long the
// median, the slow tail (p95, p99) and the slowest took, and how much of the
// API process's CPU each one used. That last number, with storage per request,
// is what a hosting bill is worked out from: this machine's speed is not the
// production host's, but the CPU-milliseconds a request needs carry over.

loadRootEnv();

function option(name: string, fallback: number): number {
  const at = process.argv.indexOf(`--${name}`);
  const value = at >= 0 ? Number(process.argv[at + 1]) : fallback;
  if (!Number.isInteger(value) || value < 1) throw new Error(`--${name} must be a whole number above zero`);
  return value;
}
const REQUESTS = option("requests", 3000);
const CONCURRENCY = option("concurrency", 32);
const KEEP = process.argv.includes("--keep");

const ownerUrl = requireEnv("DATABASE_OWNER_URL");
const scratch = `logaxp_load_${randomBytes(4).toString("hex")}`;
const onScratch = (url: string) => {
  const moved = new URL(url);
  moved.pathname = `/${scratch}`;
  return moved.toString();
};
const adminUrl = new URL(ownerUrl);
adminUrl.pathname = "/postgres";

function run(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((done, fail) => {
    // pnpm is a script on Windows, so it is run through the shell.
    const child = spawn(command, args, { env, stdio: ["ignore", "ignore", "inherit"], shell: true });
    child.on("error", fail);
    child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`${command} ${args.join(" ")} exited with code ${code}`))));
  });
}

interface Result {
  name: string;
  what: string;
  requests: number;
  concurrency: number;
  errors: number;
  per_second: number;
  ms: { p50: number; p95: number; p99: number; max: number };
  /** CPU the API process spent on each request, user and system together. For delivery, the worker's share. */
  api_cpu_ms_each: number;
}

const round = (value: number, places = 1) => Math.round(value * 10 ** places) / 10 ** places;

/** Runs `total` calls, `concurrency` at a time, and says how they went. */
async function phase(name: string, what: string, total: number, concurrency: number, call: (index: number) => Promise<boolean>): Promise<Result> {
  const took: number[] = [];
  let errors = 0;
  const slow: string[] = [];
  let next = 0;
  const cpu = await apiCpu();
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, total) }, async () => {
      while (next < total) {
        const index = next++;
        const from = performance.now();
        const ok = await call(index).catch(() => false);
        took.push(performance.now() - from);
        if (process.env.LOAD_DEBUG && performance.now() - from > 2000) slow.push(`#${index} started ${Math.round(from - started)} ms in, took ${Math.round(performance.now() - from)} ms`);
        if (!ok) errors += 1;
      }
    }),
  );
  const seconds = (performance.now() - started) / 1000;
  if (slow.length > 0) console.log(`    slow in ${name}: ${slow.slice(0, 40).join("; ")}`);
  const now = await apiCpu();
  const used = { user: now.user - cpu.user, system: now.system - cpu.system };
  took.sort((a, b) => a - b);
  const at = (fraction: number) => round(took[Math.min(took.length - 1, Math.floor(took.length * fraction))]!);
  const result: Result = {
    name,
    what,
    requests: total,
    concurrency: Math.min(concurrency, total),
    errors,
    per_second: round(total / seconds),
    ms: { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: round(took.at(-1)!) },
    api_cpu_ms_each: round((used.user + used.system) / 1000 / total, 2),
  };
  console.log(
    `  ${name.padEnd(18)} ${String(result.per_second).padStart(8)}/s   p50 ${String(result.ms.p50).padStart(7)} ms   p95 ${String(result.ms.p95).padStart(7)} ms   p99 ${String(result.ms.p99).padStart(7)} ms   cpu ${String(result.api_cpu_ms_each).padStart(6)} ms each${errors ? `   ${errors} FAILED` : ""}`,
  );
  return result;
}

let base = "";
/** The CPU the API process has used so far. The delivery phase runs in this process and is measured here. */
let cpuOf: "api" | "here" = "api";
async function apiCpu(): Promise<{ user: number; system: number }> {
  if (cpuOf === "here") return process.cpuUsage();
  return (await (await fetch(`${base}/__load/cpu`)).json()) as { user: number; system: number };
}

/** Starts the API in its own process on the scratch database and waits for it to say where it is listening. */
function startApi(databaseUrl: string): Promise<{ child: ChildProcess; url: string }> {
  return new Promise((ready, fail) => {
    const child = spawn("pnpm", ["exec", "tsx", "src/dev/loadServer.ts"], {
      cwd: resolve(import.meta.dirname, "../.."),
      env: { ...process.env, LOAD_DATABASE_APP_URL: databaseUrl },
      stdio: ["ignore", "pipe", "inherit"],
      shell: true,
    });
    let heard = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      heard += chunk.toString();
      const said = /LISTENING (\S+)/.exec(heard);
      if (said) ready({ child, url: said[1]! });
    });
    child.on("error", fail);
    child.on("exit", (code) => fail(new Error(`the API process stopped (code ${code}) before it was ready`)));
  });
}

/** Stops the API and whatever it started. On Windows the shell's child would otherwise outlive it. */
function stopApi(child: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (process.platform === "win32" && child.pid) spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" }).on("exit", () => done());
    else {
      child.once("exit", () => done());
      child.kill("SIGTERM");
    }
  });
}

const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
let failed = false;

try {
  console.log(`Load test: ${REQUESTS} requests, ${CONCURRENCY} at a time, on ${cpus().length} logical CPUs (${cpus()[0]?.model.trim()}), ${round(totalmem() / 2 ** 30)} GB`);
  // A run that was interrupted cannot tidy up after itself. Say so, and leave the dropping to a person.
  const stale = await admin.query<{ datname: string }>("SELECT datname FROM pg_database WHERE datname LIKE 'logaxp_load_%' ORDER BY 1");
  for (const left of stale.rows) console.log(`Note: an earlier run left the scratch database ${left.datname}. Drop it with: DROP DATABASE ${left.datname};`);
  console.log(`Preparing scratch database ${scratch}…`);
  await admin.query(`CREATE DATABASE ${scratch}`);
  await run("pnpm", ["--silent", "--filter", "@logaxp/db", "migrate"], { ...process.env, DATABASE_OWNER_URL: onScratch(ownerUrl) });

  const ownerPool = createPool(onScratch(ownerUrl));
  const config = loadConfig();
  const api = await startApi(onScratch(requireEnv("DATABASE_APP_URL")));
  base = api.url;

  try {
    // Two workspaces, so every query is filtered by workspace as it is in life.
    const password = `load-${randomBytes(12).toString("hex")}`;
    const make = async (label: string) => {
      const slug = `load-${label}-${randomBytes(3).toString("hex")}`;
      const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
      const email = `agent@${slug}.test`;
      const workspace = await provisionWorkspace(ownerPool, {
        slug,
        name: `Load ${label}`,
        ticketPrefix: label === "a" ? "LDA" : "LDB",
        staff: [{ email, displayName: "Agent", role: "admin", password }],
        application: { name: "Shop", slug: "shop", contextFields: [] },
        sandboxApiKey: apiKey,
        secretsKey: requireEnv("SECRETS_KEY"),
      });
      const signIn = await fetch(`${base}/v1/staff/sessions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ workspace: slug, email, password }) });
      if (signIn.status !== 204) throw new Error(`could not sign in to the load workspace (${signIn.status})`);
      return { ...workspace, apiKey, cookie: signIn.headers.getSetCookie()[0]!.split(";")[0]! };
    };
    const a = await make("a");
    const b = await make("b");

    const sizeBefore = (await ownerPool.query<{ bytes: string }>("SELECT pg_database_size(current_database())::text AS bytes")).rows[0]!.bytes;
    const topics = ["payment", "booking", "account", undefined];
    const subjects = ["Charged twice for my order", "Refund has not arrived", "Cannot sign in to my account", "Change the name on a booking", "Where is my ticket email?"];
    const ids: string[] = [];
    const json = { "content-type": "application/json" };
    const agent = { cookie: a.cookie, origin: config.webOrigin };

    // A few requests first, not counted: connections open and code warms up once, as on a server that has been running.
    await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        fetch(`${base}/v1/tickets`, {
          method: "POST",
          headers: { ...json, authorization: `Bearer ${b.apiKey}`, "idempotency-key": `warm-${index}` },
          body: JSON.stringify({ customer: { external_user_id: `warm-${index % 5}` }, subject: "Warm-up", body: "Not counted." }),
        }).then((response) => response.arrayBuffer()),
      ),
    );

    // Building the database wrote a great deal at once. Let the database finish putting that on disk
    // before measuring, or the first requests are timed waiting for it (several seconds, on a laptop's disk).
    await admin.query("CHECKPOINT");

    console.log("");
    const results: Result[] = [];

    results.push(
      await phase("create request", "A connected application opens a request (POST /v1/tickets).", REQUESTS, CONCURRENCY, async (index) => {
        // One in ten goes to the second workspace.
        const workspace = index % 10 === 9 ? b : a;
        const response = await fetch(`${base}/v1/tickets`, {
          method: "POST",
          headers: { ...json, authorization: `Bearer ${workspace.apiKey}`, "idempotency-key": `load-${index}` },
          body: JSON.stringify({
            customer: { external_user_id: `user-${index % 500}`, email: `user-${index % 500}@example.com`, name: `Customer ${index % 500}` },
            subject: subjects[index % subjects.length],
            body: "I placed an order yesterday and something has gone wrong with it. Could you look into it and let me know what happens next? Thank you.",
            ...(topics[index % topics.length] ? { category: topics[index % topics.length] } : {}),
          }),
        });
        if (response.status !== 201) return false;
        const created = (await response.json()) as { id: string };
        if (workspace === a) ids.push(created.id);
        return true;
      }),
    );

    // A database that has been running knows how big its tables are; a new one has to be told.
    await ownerPool.query("ANALYZE");

    const reads = Math.max(200, Math.floor(REQUESTS / 2));
    const ok = async (response: Response) => {
      await response.arrayBuffer();
      return response.ok;
    };
    results.push(await phase("list inbox", "An agent's inbox list (GET /v1/agent/tickets).", reads, CONCURRENCY, () => fetch(`${base}/v1/agent/tickets?view=all`, { headers: agent }).then(ok)));
    results.push(await phase("inbox counts", "The sidebar's counts (GET /v1/agent/inbox-counts).", reads, CONCURRENCY, () => fetch(`${base}/v1/agent/inbox-counts`, { headers: agent }).then(ok)));
    results.push(
      await phase("open request", "An agent opens one request (GET /v1/agent/tickets/:id).", reads, CONCURRENCY, (index) =>
        fetch(`${base}/v1/agent/tickets/${ids[(index * 7919) % ids.length]}`, { headers: agent }).then(ok),
      ),
    );
    const replies = Math.min(ids.length, Math.max(200, Math.floor(REQUESTS / 3)));
    results.push(
      await phase("reply", "An agent replies; a notification is queued (POST …/messages).", replies, CONCURRENCY, (index) =>
        fetch(`${base}/v1/agent/tickets/${ids[index]}/messages`, {
          method: "POST",
          headers: { ...json, ...agent },
          body: JSON.stringify({ body: "Thanks for getting in touch. I can see the order and have asked our payments team to check it. I will write again today.", visibility: "public" }),
        }).then(ok),
      ),
    );
    results.push(await phase("search", "Search across requests and messages (GET /v1/agent/search).", Math.max(100, Math.floor(REQUESTS / 10)), Math.min(CONCURRENCY, 16), () => fetch(`${base}/v1/agent/search?q=refund`, { headers: agent }).then(ok)));
    results.push(await phase("report", "The 30-day report (GET /v1/agent/reports).", 40, 4, () => fetch(`${base}/v1/agent/reports?days=30`, { headers: agent }).then(ok)));

    // Delivery: what the worker does for each queued notification, five at a time as the worker runs,
    // with a transport that discards the email instead of sending it.
    const queued = await ownerPool.query<DeliverNotificationPayload>(`SELECT workspace_id AS "workspaceId", id AS "notificationId" FROM notifications WHERE status = 'pending'`);
    const discard = { send: async () => undefined };
    const portal = { scheme: config.portalScheme, baseDomain: config.portalBaseDomain, employeeBaseDomain: config.employeePortalBaseDomain };
    if (queued.rows.length > 0) {
      cpuOf = "here";
      results.push(
        await phase("deliver", "The worker prepares and records one notification email (not sent).", queued.rows.length, 5, async (index) => {
          await deliverNotification(ownerPool, discard, portal, config.inboundEmailDomain, queued.rows[index]!);
          return true;
        }),
      );
    }

    const sizeAfter = (await ownerPool.query<{ bytes: string }>("SELECT pg_database_size(current_database())::text AS bytes")).rows[0]!.bytes;
    const stored = await ownerPool.query<{ tickets: number; messages: number }>("SELECT (SELECT count(*)::int FROM tickets) AS tickets, (SELECT count(*)::int FROM messages) AS messages");
    const bytesEach = Math.round((Number(sizeAfter) - Number(sizeBefore)) / (REQUESTS + 60));
    failed = results.some((result) => result.errors > 0);

    console.log("");
    console.log(`  storage: ${round(bytesEach / 1024)} KB of database for each request created (${stored.rows[0]!.tickets} requests, ${stored.rows[0]!.messages} messages in all)`);

    const report = {
      ran_at: new Date().toISOString(),
      machine: { cpus: cpus().length, model: cpus()[0]?.model.trim() ?? "unknown", memory_gb: round(totalmem() / 2 ** 30), platform: process.platform, node: process.version },
      settings: { requests: REQUESTS, concurrency: CONCURRENCY, api_database_connections: 10, worker_concurrency: 5 },
      results,
      storage: { database_bytes_per_request: bytesEach, requests: stored.rows[0]!.tickets, messages: stored.rows[0]!.messages },
    };
    const directory = resolve(import.meta.dirname, "../../../..", ".loadtest");
    await mkdir(directory, { recursive: true });
    const file = resolve(directory, `${report.ran_at.replace(/[:.]/g, "-")}.json`);
    await writeFile(file, JSON.stringify(report, null, 2));
    console.log(`  report: ${file}`);
    if (failed) console.log("\nSOME REQUESTS FAILED. The numbers above include them; a failed request is not a fast one.");
  } finally {
    await stopApi(api.child);
    await ownerPool.end();
  }
} finally {
  if (KEEP) console.log(`\nKept the scratch database ${scratch}. Drop it when you have finished: DROP DATABASE ${scratch};`);
  else await admin.query(`DROP DATABASE IF EXISTS ${scratch} WITH (FORCE)`).catch((error: unknown) => console.error("could not drop the scratch database:", error));
  await admin.end();
}
process.exit(failed ? 1 : 0);
