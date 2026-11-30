import "./env.ts";
import assert from "node:assert/strict";
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { inflateRawSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
// The library's own signer, used here to play the provider's part.
import { signXml } from "@node-saml/node-saml/lib/xml.js";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Single sign-on by SAML: a signed answer to a request this server made signs
// someone in, and nothing else does. Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");
const IDP = "https://idp.acme-saml.test";
const ENTRY = `${IDP}/sso`;

// ---- A stand-in identity provider: a key, and a certificate for it --------------

/** Just enough ASN.1 to make a self-signed certificate, so the test needs no key or certificate kept in a file. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}
function selfSigned(keys: { publicKey: KeyObject; privateKey: KeyObject }, notAfter = "20460101000000Z"): string {
  const sha256WithRsa = der(0x30, der(0x06, Buffer.from("2a864886f70d01010b", "hex")), der(0x05));
  const name = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from("550403", "hex")), der(0x0c, Buffer.from("Test identity provider")))));
  const time = (value: string) => der(0x18, Buffer.from(value));
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([1]), randomBytes(8)])),
    sha256WithRsa,
    name,
    der(0x30, time("20200101000000Z"), time(notAfter)),
    name,
    keys.publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = createSign("sha256").update(tbs).sign(keys.privateKey);
  const certificate = der(0x30, tbs, sha256WithRsa, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return `-----BEGIN CERTIFICATE-----\n${certificate.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`;
}
const idpKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const strangerKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const idpCert = selfSigned(idpKeys);
const pem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }).toString();

interface Fixture extends Provisioned {
  slug: string;
  admin: string;
  agent: string;
  emails: { admin: string; agent: string };
  entity: string;
  acs: string;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;
const domain = `acme-${unique()}.test`;

const call = (method: "GET" | "PUT" | "DELETE", cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const samlConnection = (extra: object = {}) => ({
  protocol: "saml",
  saml_entry_point: ENTRY,
  saml_idp_issuer: IDP,
  saml_idp_cert: idpCert,
  email_domains: [domain],
  enabled: true,
  auto_provision: true,
  default_desks: ["customer"],
  enforced: false,
  ...extra,
});

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `saml-${label}-${suffix}`;
  const emails = { admin: `admin-${suffix}@${domain}`, agent: `agent-${suffix}@${domain}` };
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Saml ${label}`,
    ticketPrefix: label === "a" ? "SMA" : "SMB",
    staff: [
      { email: emails.admin, displayName: "Admin", role: "admin", password: PASSWORD },
      { email: emails.agent, displayName: "Agent", role: "agent", password: PASSWORD },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = async (email: string) => {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email, password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    return `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
  };
  const base = `${config.webOrigin}/v1/staff/sso/saml/${slug}`;
  return { ...provisioned, slug, emails, admin: await cookie(emails.admin), agent: await cookie(emails.agent), entity: base, acs: `${base}/acs` };
}

// ---- Playing the provider -------------------------------------------------------

/** Starts a sign-in and reads the request this server sent the provider. */
async function begin(fixture: Fixture) {
  const started = await app.inject({ method: "GET", url: `/v1/staff/sso/start?workspace=${fixture.slug}` });
  assert.equal(started.statusCode, 302, started.body);
  const location = new URL(started.headers.location as string);
  const request = inflateRawSync(Buffer.from(location.searchParams.get("SAMLRequest") ?? "", "base64")).toString("utf8");
  return { location, request, id: /\bID="([^"]+)"/.exec(request)?.[1] ?? "" };
}

interface Answer {
  email?: string;
  requestId?: string | null;
  audience?: string;
  issuer?: string;
  recipient?: string;
  minutesValid?: number;
  key?: KeyObject | null;
  /** Changes the answer after it has been signed. */
  tamper?: (xml: string) => string;
}
/** The provider's answer about one person, as it would post it. */
function answer(fixture: Fixture, options: Answer): string {
  const now = Date.now();
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const id = `_${randomBytes(12).toString("hex")}`;
  const issuer = options.issuer ?? IDP;
  const recipient = options.recipient ?? fixture.acs;
  const until = at(options.minutesValid ?? 5);
  const inResponseTo = options.requestId ? ` InResponseTo="${options.requestId}"` : "";
  const assertion =
    `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}a" Version="2.0" IssueInstant="${at(0)}">` +
    `<saml:Issuer>${issuer}</saml:Issuer>` +
    `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${options.email ?? fixture.emails.agent}</saml:NameID>` +
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData NotOnOrAfter="${until}" Recipient="${recipient}"${inResponseTo}/></saml:SubjectConfirmation></saml:Subject>` +
    `<saml:Conditions NotBefore="${at(-1)}" NotOnOrAfter="${until}"><saml:AudienceRestriction><saml:Audience>${options.audience ?? fixture.entity}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
    `<saml:AuthnStatement AuthnInstant="${at(0)}" SessionIndex="${id}s"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
    `<saml:AttributeStatement><saml:Attribute Name="displayName"><saml:AttributeValue>Ada Obi</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
    `</saml:Assertion>`;
  let xml =
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}r" Version="2.0" IssueInstant="${at(0)}" Destination="${recipient}"${inResponseTo}>` +
    `<saml:Issuer>${issuer}</saml:Issuer>` +
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>` +
    assertion +
    `</samlp:Response>`;
  const key = options.key === undefined ? idpKeys.privateKey : options.key;
  if (key) {
    xml = signXml(xml, "//*[local-name(.)='Assertion']", { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: "after" }, { privateKey: pem(key), signatureAlgorithm: "sha256" });
  }
  return Buffer.from(options.tamper ? options.tamper(xml) : xml).toString("base64");
}
/** Posts an answer to a workspace's address, as the browser carries it there, and says what came of it. */
async function post(fixture: Fixture, samlResponse: string, to = fixture) {
  const back = await app.inject({
    method: "POST",
    url: `/v1/staff/sso/saml/${to.slug}/acs`,
    headers: { "content-type": "application/x-www-form-urlencoded", origin: IDP },
    payload: new URLSearchParams({ SAMLResponse: samlResponse, RelayState: "" }).toString(),
  });
  assert.equal(back.statusCode, 303, back.body);
  const session = back.cookies.find((entry) => entry.name === "lxp_staff");
  return { cookie: session ? `lxp_staff=${session.value}` : null, error: new URL(back.headers.location as string).searchParams.get("sso_error") };
}
/** A whole sign-in: the request, then the provider's answer to it, changed as `options` says. */
async function signIn(fixture: Fixture, options: Answer = {}) {
  const { id } = await begin(fixture);
  return post(fixture, answer(fixture, { requestId: id, ...options }));
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("setting up SAML", () => {
  test("an administrator gives the provider's address, name and certificate; nothing secret is asked for", async () => {
    assert.equal((await call("PUT", a.agent, "/v1/admin/sso", samlConnection())).statusCode, 403);

    for (const [bad, code] of [
      [{ saml_idp_cert: `-----BEGIN CERTIFICATE-----\n${"A".repeat(400)}\n-----END CERTIFICATE-----` }, "invalid_certificate"],
      [{ saml_idp_cert: selfSigned(idpKeys, "20210101000000Z") }, "invalid_certificate"],
      [{ saml_entry_point: "http://idp.acme-saml.test/sso" }, "invalid_entry_point"],
    ] as const) {
      const refused = await call("PUT", a.admin, "/v1/admin/sso", samlConnection(bad));
      assert.equal(refused.statusCode, 422, refused.body);
      assert.equal(refused.json().error.code, code);
    }

    // Pasted without its BEGIN and END lines, as some providers show it.
    const bare = idpCert.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    const saved = await call("PUT", a.admin, "/v1/admin/sso", samlConnection({ saml_idp_cert: bare }));
    assert.equal(saved.statusCode, 200, saved.body);
    const overview = saved.json();
    assert.equal(overview.connection.protocol, "saml");
    assert.equal(overview.connection.saml_idp_issuer, IDP);
    assert.equal(overview.connection.saml_idp_cert, idpCert);
    assert.deepEqual([overview.saml.entity_id, overview.saml.acs_url], [a.entity, a.acs]);
    assert.match(overview.saml.certificate_expires_at, /^2046-/);

    const metadata = await app.inject({ url: `/v1/staff/sso/saml/${a.slug}` });
    assert.equal(metadata.statusCode, 200);
    assert.match(metadata.body, new RegExp(`entityID="${a.entity}"`));
    assert.match(metadata.body, new RegExp(`Location="${a.acs}"`));

    assert.equal((await call("PUT", b.admin, "/v1/admin/sso", samlConnection())).statusCode, 200);
  });

  test("the request sent to the provider names this workspace and where to answer", async () => {
    const { location, request, id } = await begin(a);
    assert.equal(`${location.origin}${location.pathname}`, ENTRY);
    assert.match(request, new RegExp(`AssertionConsumerServiceURL="${a.acs}"`));
    assert.match(request, new RegExp(`<saml:Issuer[^>]*>${a.entity}</saml:Issuer>`));
    assert.ok(id.length > 10);
  });
});

describe("signing in with SAML", () => {
  test("a signed answer to this server's own request signs the person in", async () => {
    const { cookie, error } = await signIn(a);
    assert.equal(error, null);
    assert.ok(cookie);
    const me = (await call("GET", cookie, "/v1/staff/me")).json();
    assert.equal(me.display_name, "Agent");
    assert.equal(me.workspace.name, "Saml a");
    const audit = await ownerPool.query("SELECT 1 FROM audit_log WHERE workspace_id = $1 AND action = 'staff.signed_in' AND data->>'method' = 'single sign-on'", [a.workspaceId]);
    assert.ok(audit.rowCount! >= 1);
  });

  test("someone new at the company's domain is added as an agent; anyone at another domain is turned away", async () => {
    const newcomer = `ada-${unique()}@${domain}`;
    const added = await signIn(a, { email: newcomer });
    assert.equal(added.error, null);
    assert.equal((await call("GET", added.cookie!, "/v1/staff/me")).json().display_name, "Ada Obi");
    const row = await ownerPool.query<{ role: string }>(
      "SELECT m.role FROM staff_memberships m JOIN staff_users u ON u.id = m.staff_user_id WHERE m.workspace_id = $1 AND u.email = $2",
      [a.workspaceId, newcomer],
    );
    assert.equal(row.rows[0]!.role, "agent");

    const outsider = await signIn(a, { email: "mallory@elsewhere.test" });
    assert.deepEqual(outsider, { cookie: null, error: "domain_not_allowed" });
  });

  test("an answer is refused unless it is the provider's, about this workspace, in time, and unaltered", async () => {
    const refusals: [string, Answer][] = [
      ["signed by someone else's key", { key: strangerKeys.privateKey }],
      ["not signed at all", { key: null }],
      ["changed after it was signed", { tamper: (xml) => xml.replace(a.emails.agent, a.emails.admin) }],
      ["a second assertion slipped in beside the signed one", { tamper: (xml) => xml.replace("<saml:Assertion ", `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_evil" Version="2.0" IssueInstant="${new Date().toISOString()}"><saml:Issuer>${IDP}</saml:Issuer><saml:Subject><saml:NameID>${a.emails.admin}</saml:NameID></saml:Subject></saml:Assertion><saml:Assertion `) }],
      ["from a provider with another name", { issuer: "https://idp.someone-else.test" }],
      ["addressed to another workspace", { audience: b.entity }],
      ["already out of date", { minutesValid: -10 }],
    ];
    for (const [what, options] of refusals) {
      assert.deepEqual(await signIn(a, options), { cookie: null, error: "provider_refused" }, what);
    }
  });

  test("an answer to no request, or to a request already answered, is refused", async () => {
    // Started at the provider, not here.
    assert.deepEqual(await post(a, answer(a, { requestId: null })), { cookie: null, error: "provider_refused" });
    assert.deepEqual(await post(a, answer(a, { requestId: `_${randomBytes(12).toString("hex")}` })), { cookie: null, error: "provider_refused" });

    // The same answer posted twice: the first signs in, the second does not.
    const { id } = await begin(a);
    const once = answer(a, { requestId: id });
    assert.ok((await post(a, once)).cookie);
    assert.deepEqual(await post(a, once), { cookie: null, error: "provider_refused" });

    // A new answer to that same, spent request.
    assert.deepEqual(await post(a, answer(a, { requestId: id })), { cookie: null, error: "provider_refused" });
  });

  test("an answer made for one workspace does not sign anyone in to another, even with the same provider", async () => {
    const forA = await begin(a);
    const carried = answer(a, { requestId: forA.id });
    assert.deepEqual(await post(a, carried, b), { cookie: null, error: "provider_refused" });
    // Nor does a request made at one workspace let an answer in at the other.
    const dressed = answer(b, { requestId: forA.id, email: b.emails.agent });
    assert.deepEqual(await post(b, dressed), { cookie: null, error: "provider_refused" });
    // The request is still good where it was made.
    assert.ok((await post(a, carried)).cookie);
  });

  test("a workspace with no SAML connection has no address to answer at", async () => {
    const back = await app.inject({
      method: "POST",
      url: "/v1/staff/sso/saml/no-such-workspace/acs",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({ SAMLResponse: answer(a, { requestId: "_x" }) }).toString(),
    });
    assert.equal(back.statusCode, 303);
    assert.equal(new URL(back.headers.location as string).searchParams.get("sso_error"), "not_set_up");
  });

  test("going back to OpenID Connect needs its secret, and removing the connection closes the address", async () => {
    const back = await call("PUT", a.admin, "/v1/admin/sso", { issuer: "https://idp.acme.test", client_id: "client", email_domains: [domain], enabled: true, auto_provision: true, default_desks: ["customer"], enforced: false });
    assert.ok(back.statusCode === 422, back.body);

    assert.equal((await call("DELETE", a.admin, "/v1/admin/sso")).statusCode, 204);
    const { id } = await begin(b);
    assert.deepEqual(await post(a, answer(a, { requestId: id })), { cookie: null, error: "not_set_up" });
    assert.equal((await ownerPool.query("SELECT 1 FROM saml_cache WHERE workspace_id = $1", [a.workspaceId])).rowCount, 0);
  });
});
