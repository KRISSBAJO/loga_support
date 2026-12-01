import { createPool } from "@logaxp/db";
import { loadConfig } from "./config.ts";
import { StreamHub } from "./lib/stream.ts";
import { buildApp } from "./server.ts";
import { createAiClient } from "./ai/client.ts";
import { AgentRunner } from "./services/aiAgent.ts";

const config = loadConfig();
const pool = createPool(config.databaseAppUrl);
const hub = new StreamHub();
await hub.start(config.databaseAppUrl);
const ai = createAiClient(config.ai);
const app = await buildApp(pool, config, { logger: true, hub, ai });
// The AI agent answers customers from this process: woken by the database when one writes.
const agent = new AgentRunner(pool, ai, { scheme: config.portalScheme, customerDomain: config.portalBaseDomain, employeeDomain: config.employeePortalBaseDomain });
await agent.start(config.databaseAppUrl);

await app.listen({ port: config.port, host: process.env.API_HOST ?? "127.0.0.1" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await agent.stop();
    await hub.stop();
    await pool.end();
    process.exit(0);
  });
}
