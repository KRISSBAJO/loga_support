import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { trustedDeskOrigin } from "../src/lib/deskOrigin.ts";
import { provisionWorkspace } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Which pages may change things through a signed-in person's session: an exact
// list of https origins, never worked out from headers the request carries.

loadRootEnv();

const STAGING = "https://logarelay-web-quijg.test.hoiststack.com";

describe("the trusted desk origins", () => {
  test("on staging: its own address and https://logarelay.com, exactly", () => {
    assert.ok(trustedDeskOrigin(STAGING, STAGING));
    assert.ok(trustedDeskOrigin("https://logarelay.com", STAGING));
    for (const refused of [
      "http://logarelay.com",
      "https://www.logarelay.com",
      "https://logarelay.com:8443",
      "https://logarelay.com.evil.example",
      "https://evil-logarelay.com",
      "https://evil.example",
      "http://logarelay-web-quijg.test.hoiststack.com",
      "null",
      "",
    ]) {
      assert.equal(trustedDeskOrigin(refused, STAGING), false, refused);
    }
  });

  test("anywhere else, only the configured address", () => {
    assert.ok(trustedDeskOrigin("https://desk.example.com", "https://desk.example.com"));
    assert.equal(trustedDeskOrigin("https://logarelay.com", "https://desk.example.com"), false, "logarelay.com is trusted only in front of staging");
    assert.equal(trustedDeskOrigin("http://desk.example.com", "https://desk.example.com"), false);
  });
});

describe("a change through a session", () => {
  const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
  let config: Config;
  let ownerPool: Pool;
  let appPool: Pool;
  let app: FastifyInstance;
  let cookie: string;

  before(async () => {
    config = { ...loadConfig(), rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } };
    ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
    appPool = createPool(requireEnv("DATABASE_APP_URL"));
    app = await buildApp(appPool, config);
    const suffix = randomBytes(4).toString("hex");
    const slug = `origin-${suffix}`;
    await provisionWorkspace(ownerPool, {
      slug,
      name: "Origin",
      ticketPrefix: "ORG",
      staff: [{ email: `admin-${suffix}@origin.test`, displayName: "admin", role: "admin", password: PASSWORD }],
      application: { name: "App", slug: "app", contextFields: [] },
      sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
      secretsKey: requireEnv("SECRETS_KEY"),
    });
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: `admin-${suffix}@origin.test`, password: PASSWORD } });
    cookie = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  });
  after(async () => {
    await app?.close();
    await appPool?.end();
    await ownerPool?.end();
  });

  const make = (headers: Record<string, string>) =>
    app.inject({ method: "POST", url: "/v1/agent/channels", headers: { cookie, ...headers }, payload: { name: `o-${randomBytes(4).toString("hex")}` } });

  test("is accepted from the configured address, or with no Origin at all (a native app)", async () => {
    assert.equal((await make({ origin: config.webOrigin })).statusCode, 201);
    assert.equal((await make({})).statusCode, 201);
  });

  test("is refused from another site, whatever Host or X-Forwarded-Host it claims", async () => {
    for (const headers of <Record<string, string>[]>[
      { origin: "https://evil.example" },
      { origin: "https://evil.example", host: "evil.example" },
      { origin: "https://evil.example", "x-forwarded-host": "evil.example" },
      { origin: config.webOrigin.replace(/^https?:/, (scheme) => (scheme === "https:" ? "http:" : "https:")) },
    ]) {
      const refused = await make(headers);
      assert.deepEqual([refused.statusCode, refused.json().error.code], [403, "forbidden_origin"], JSON.stringify(headers));
    }
  });
});
