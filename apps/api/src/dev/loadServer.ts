import { createPool, type ObjectStore } from "@logaxp/db";
import { loadConfig } from "../config.ts";
import { buildApp } from "../server.ts";

// The API as the load test runs it: its own process, so the test's own work
// does not count against it, on the database named by LOAD_DATABASE_APP_URL.
// Started by loadTest.ts and nothing else. It refuses to start without that
// variable, so it can never be pointed at a real database by accident.

const databaseUrl = process.env.LOAD_DATABASE_APP_URL;
if (!databaseUrl) throw new Error("loadServer.ts is started by the load test (pnpm load:test), not by hand.");

/** Uploads are not part of the test; nothing here should reach a file store. */
const noStore: ObjectStore = { put: async () => undefined, get: async () => Buffer.alloc(0), delete: async () => undefined };
const unlimited = 10 ** 9;

const config = {
  ...loadConfig(),
  databaseAppUrl: databaseUrl,
  // The API is what is being measured, not its limiter.
  rateLimits: { global: unlimited, signIn: unlimited, createTicket: unlimited, portalSignIn: unlimited, upload: unlimited, signup: unlimited, ai: unlimited },
};
const pool = createPool(databaseUrl);
const app = await buildApp(pool, config, {
  store: noStore,
  ai: { available: false, providers: [], complete: async () => Promise.reject(new Error("no model in a load test")) },
});

// How much CPU this process has used so far, for the test to take differences of.
app.get("/__load/cpu", async () => process.cpuUsage());

const address = await app.listen({ port: 0, host: "127.0.0.1" });
console.log(`LISTENING ${address}`);

process.on("SIGTERM", () => void app.close().then(() => pool.end()).then(() => process.exit(0)));
