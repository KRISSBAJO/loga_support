import { createPool } from "@logaxp/db";
import { loadConfig } from "./config.ts";
import { StreamHub } from "./lib/stream.ts";
import { buildApp } from "./server.ts";

const config = loadConfig();
const pool = createPool(config.databaseAppUrl);
const hub = new StreamHub();
await hub.start(config.databaseAppUrl);
const app = await buildApp(pool, config, { logger: true, hub });

await app.listen({ port: config.port, host: process.env.API_HOST ?? "127.0.0.1" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    await app.close();
    await hub.stop();
    await pool.end();
    process.exit(0);
  });
}
