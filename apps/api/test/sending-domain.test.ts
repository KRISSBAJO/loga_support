import "./env.ts";
import assert from "node:assert/strict";
import { createPublicKey, randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, recheckSendingDomains, requireEnv, sendingIdentity, withWorkspace, type Pool } from "@logaxp/db";
import { composingMailer, mailerTransport, type EmailTransport, type OutboundEmail } from "../../worker/src/email.ts";
import { sendAsCompany } from "../../worker/src/sendAsCompany.ts";
import { sendSignInLink } from "../../worker/src/sendSignInLink.ts";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Company sending domains: an address is used only once its signing key is
// seen in DNS, mail then goes from it and is signed, and it stops being used
// when the key goes. Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(5).toString("hex");
const SHARED = "notifications@platform.example";

/** DNS, as the test says it is. A name with no entry does not exist; `down` makes it not answer. */
const dns = new Map<string, string[][]>();
let down = false;
const lookup = async (name: string) => {
  if (down) throw Object.assign(new Error("queryTxt ETIMEOUT"), { code: "ETIMEOUT" });
  const found = dns.get(name);
  if (!found) throw Object.assign(new Error("queryTxt ENOTFOUND"), { code: "ENOTFOUND" });
  return found;
};

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  admin: string;
  agent: string;
  contactId: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;
const domain = `acme-${unique()}.example`;

const call = (method: "GET" | "PUT" | "POST" | "DELETE", cookie: string, url: string, payload?: object) =>
  app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const state = async (fixture: Fixture) => (await call("GET", fixture.admin, "/v1/admin/sending-domain")).json().sender;
const publish = (record: { name: string; value: string }) =>
  // As a DNS host stores a long value: in pieces of at most 255 characters.
  dns.set(record.name, [record.value.match(/.{1,255}/g)!]);

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `send-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@send.test`, agent: `agent-${suffix}@send.test` };
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Sender ${label}`,
    ticketPrefix: label === "a" ? "SNA" : "SNB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "Shop", slug: "shop", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const signIn = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(signIn.statusCode, 204, signIn.body);
    return `lxp_staff=${signIn.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: "ada", email: "ada@example.com", name: "Ada" }, subject: "Hello", body: "Where is my order?" },
  });
  assert.equal(created.statusCode, 201, created.body);
  const contact = await ownerPool.query<{ contact_id: string }>("SELECT contact_id FROM tickets WHERE id = $1", [created.json().id]);
  return { ...provisioned, slug, apiKey, admin: await cookie(emails.admin), agent: await cookie(emails.agent), contactId: contact.rows[0]!.contact_id };
}

/** The sign-in email a customer of this workspace would be sent, as the worker hands it over and as it would go on the wire. */
async function emailFor(fixture: Fixture): Promise<{ handed: OutboundEmail; raw: string }> {
  const handed: OutboundEmail[] = [];
  const raw: string[] = [];
  const wire = mailerTransport(composingMailer(), SHARED, "test", (message) => raw.push(message));
  const spy: EmailTransport = { send: async (email) => (handed.push(email), wire.send(email)) };
  await sendSignInLink(
    appPool,
    sendAsCompany(spy, appPool, config.secretsKey),
    { scheme: "https", baseDomain: "help.example.net" },
    { workspaceId: fixture.workspaceId, contactId: fixture.contactId },
  );
  return { handed: handed[0]!, raw: raw[0]! };
}
const header = (raw: string, name: string) => new RegExp(`^${name}: (.*(?:\\r\\n[ \\t].*)*)`, "im").exec(raw)?.[1]?.replace(/\r\n\s+/g, " ");

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config, { txtLookup: lookup });
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("company sending domains", () => {
  test("a workspace starts with none, and only someone who manages settings may look", async () => {
    assert.equal(await state(a), null);
    assert.equal((await call("GET", a.agent, "/v1/admin/sending-domain")).statusCode, 403);
    assert.equal((await call("PUT", a.agent, "/v1/admin/sending-domain", { address: `support@${domain}` })).statusCode, 403);
    assert.equal((await call("POST", a.admin, "/v1/admin/sending-domain/verify")).statusCode, 404);
  });

  test("something that is not an address, or is at one of this service's own names, is refused", async () => {
    for (const address of ["support", "@acme.example", "sup port@acme.example", "a..b@acme.example", "support@acme", "support@10.0.0.1", `support@${config.inboundEmailDomain}`]) {
      const refused = await call("PUT", a.admin, "/v1/admin/sending-domain", { address });
      assert.equal(refused.statusCode, 422, `${address}: ${refused.body}`);
      assert.equal(refused.json().error.code, "invalid_address");
    }
  });

  test("claiming an address gives a key to publish, and never the private half", async () => {
    const claimed = await call("PUT", a.admin, "/v1/admin/sending-domain", { address: ` Support@${domain.toUpperCase()} ` });
    assert.equal(claimed.statusCode, 200, claimed.body);
    const sender = claimed.json().sender;
    assert.equal(sender.address, `support@${domain}`);
    assert.equal(sender.verified_at, null);
    assert.match(sender.record.name, new RegExp(`^lxp[0-9a-f]{10}\\._domainkey\\.${domain.replace(/\./g, "\\.")}$`));
    assert.match(sender.record.value, /^v=DKIM1; k=rsa; p=[A-Za-z0-9+/=]{300,}$/);
    assert.doesNotMatch(claimed.body, /PRIVATE|private_key/);

    const stored = await ownerPool.query<{ dkim_private_key: string; dkim_public_key: string }>(
      "SELECT dkim_private_key, dkim_public_key FROM sending_domains WHERE workspace_id = $1",
      [a.workspaceId],
    );
    assert.match(stored.rows[0]!.dkim_private_key, /^v1:/, "the private key is stored encrypted");
    assert.doesNotMatch(stored.rows[0]!.dkim_private_key, /BEGIN/);

    // Not proven yet: mail still goes from the shared address, unsigned.
    const { handed, raw } = await emailFor(a);
    assert.equal(handed.sender, undefined);
    assert.match(header(raw, "From")!, new RegExp(`<${SHARED}>`));
    assert.equal(header(raw, "DKIM-Signature"), undefined);
  });

  test("the check says what is missing, and passes only on this workspace's key", async () => {
    const record = (await state(a)).record;

    const missing = (await call("POST", a.admin, "/v1/admin/sending-domain/verify")).json().sender;
    assert.equal(missing.verified_at, null);
    assert.match(missing.last_check_error, /No TXT record was found/);

    dns.set(record.name, [["v=DKIM1; k=rsa; p=", "c29tZWJvZHkgZWxzZSdzIGtleQ=="]]);
    const wrong = (await call("POST", a.admin, "/v1/admin/sending-domain/verify")).json().sender;
    assert.equal(wrong.verified_at, null);
    assert.match(wrong.last_check_error, /different key/);

    down = true;
    const silent = (await call("POST", a.admin, "/v1/admin/sending-domain/verify")).json().sender;
    assert.equal(silent.verified_at, null);
    assert.match(silent.last_check_error, /could not be read/);
    down = false;

    publish(record);
    const proven = (await call("POST", a.admin, "/v1/admin/sending-domain/verify")).json().sender;
    assert.ok(proven.verified_at);
    assert.equal(proven.last_check_error, null);

    const actions = await ownerPool.query<{ action: string }>("SELECT action FROM audit_log WHERE workspace_id = $1 AND action LIKE 'sending_domain.%' ORDER BY id", [a.workspaceId]);
    assert.deepEqual(actions.rows.map((entry) => entry.action), ["sending_domain.added", "sending_domain.verified"]);
  });

  test("once proven, the workspace's mail goes from its address, signed with its key", async () => {
    const record = (await state(a)).record;
    const { handed, raw } = await emailFor(a);
    assert.equal(handed.sender?.address, `support@${domain}`);

    assert.match(header(raw, "From")!, new RegExp(`^"?Sender a Support"? <support@${domain.replace(/\./g, "\\.")}>$`));
    const signature = header(raw, "DKIM-Signature")!;
    assert.ok(signature, "the message is signed");
    assert.match(signature, new RegExp(`d=${domain.replace(/\./g, "\\.")};`));
    assert.match(signature, new RegExp(`s=${record.name.split(".")[0]};`));
    assert.match(signature, /h=[^;]*from/i);

    // The key that signs is the one whose public half was published.
    const identity = await withWorkspace(appPool, a.workspaceId, (tx) => sendingIdentity(tx, config.secretsKey));
    const published = record.value.split("p=")[1];
    assert.equal(createPublicKey(identity!.privateKey).export({ type: "spki", format: "der" }).toString("base64"), published);

    // Another workspace's mail is untouched.
    const other = await emailFor(b);
    assert.equal(other.handed.sender, undefined);
    assert.match(header(other.raw, "From")!, new RegExp(`<${SHARED}>`));
    assert.equal(header(other.raw, "DKIM-Signature"), undefined);
  });

  test("a second workspace on the same domain has its own key and must publish it", async () => {
    const claimed = (await call("PUT", b.admin, "/v1/admin/sending-domain", { address: `billing@${domain}` })).json().sender;
    const first = (await state(a)).record;
    assert.notEqual(claimed.record.name, first.name);
    assert.notEqual(claimed.record.value, first.value);

    const unproven = (await call("POST", b.admin, "/v1/admin/sending-domain/verify")).json().sender;
    assert.equal(unproven.verified_at, null);
    assert.equal((await emailFor(b)).handed.sender, undefined);

    assert.equal((await call("DELETE", b.admin, "/v1/admin/sending-domain")).statusCode, 204);
    assert.equal(await state(b), null);
    assert.ok((await state(a)).verified_at);
  });

  test("a new name before the @ keeps the proof; a new domain starts again", async () => {
    const before = await state(a);
    const renamed = (await call("PUT", a.admin, "/v1/admin/sending-domain", { address: `help@${domain}` })).json().sender;
    assert.equal(renamed.address, `help@${domain}`);
    assert.ok(renamed.verified_at);
    assert.deepEqual(renamed.record, before.record);
    assert.equal((await emailFor(a)).handed.sender?.address, `help@${domain}`);
  });

  test("the daily look leaves a proven address alone unless its key has gone", async () => {
    down = true;
    assert.equal(await recheckSendingDomains(appPool, lookup), 0);
    assert.ok((await state(a)).verified_at, "DNS not answering changes nothing");
    down = false;

    assert.equal(await recheckSendingDomains(appPool, lookup), 0);
    assert.ok((await state(a)).verified_at);

    dns.delete((await state(a)).record.name);
    assert.equal(await recheckSendingDomains(appPool, lookup), 1);
    const lapsed = await state(a);
    assert.equal(lapsed.verified_at, null);
    assert.match(lapsed.last_check_error, /stopped being used/);
    assert.equal(await recheckSendingDomains(appPool, lookup), 0);

    // Mail still goes, from the shared address.
    const { handed, raw } = await emailFor(a);
    assert.equal(handed.sender, undefined);
    assert.match(header(raw, "From")!, new RegExp(`<${SHARED}>`));
    const audit = await ownerPool.query<{ actor_type: string }>("SELECT actor_type FROM audit_log WHERE workspace_id = $1 AND action = 'sending_domain.lapsed'", [a.workspaceId]);
    assert.deepEqual(audit.rows, [{ actor_type: "system" }]);

    // Publishing the record again and checking brings it back.
    publish(lapsed.record);
    assert.ok((await call("POST", a.admin, "/v1/admin/sending-domain/verify")).json().sender.verified_at);
  });

  test("a new domain starts again with a new key, and removing goes back to the shared address", async () => {
    const before = await state(a);
    const moved = (await call("PUT", a.admin, "/v1/admin/sending-domain", { address: `help@other-${domain}` })).json().sender;
    assert.equal(moved.verified_at, null);
    assert.notEqual(moved.record.value, before.record.value);
    assert.equal((await emailFor(a)).handed.sender, undefined);

    publish(moved.record);
    assert.ok((await call("POST", a.admin, "/v1/admin/sending-domain/verify")).json().sender.verified_at);
    assert.equal((await emailFor(a)).handed.sender?.domain, `other-${domain}`);

    assert.equal((await call("DELETE", a.admin, "/v1/admin/sending-domain")).statusCode, 204);
    assert.equal(await state(a), null);
    assert.equal((await emailFor(a)).handed.sender, undefined);
  });
});
