import { createHash } from "node:crypto";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { decryptSecret, encryptSecret, parseWebhookUrl, resolveWebhookTarget, WebhookTargetError, withWorkspace, type Pool, type Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { createStaffSession } from "../lib/auth.ts";
import { DomainError } from "../lib/errors.ts";
import { hashPassword, hashToken, randomToken } from "../lib/secrets.ts";
import { cleanDomains } from "./organizations.ts";

// Single sign-on through a workspace's own identity provider, by OpenID
// Connect's authorization-code flow with PKCE.
//
// What is trusted, and why:
//   * The provider's addresses come from its own discovery document, fetched
//     from the issuer the administrator typed. Every address must be public
//     https (the same rule as webhooks), so the server cannot be pointed at
//     something inside the network.
//   * An ID token is accepted only if it is signed by a key the provider
//     publishes, names this issuer and this client, has not expired, and
//     carries the nonce this sign-in started with.
//   * The email in it must be verified by the provider and at one of the
//     domains the connection lists. The database checks the domain again.
//   * The "state" a sign-in comes back with is random, kept for ten minutes
//     and usable once.

export interface SsoDeps {
  fetch: typeof fetch;
  /** False in tests, where the provider is a stand-in with no real address to look up. */
  checkAddresses: boolean;
}

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface ConnectionInput {
  issuer: string;
  client_id: string;
  /** Left out on a later save to keep the one already stored. */
  client_secret?: string | undefined;
  email_domains: string[];
  enabled: boolean;
  auto_provision: boolean;
  default_desks: ("customer" | "employee")[];
  default_custom_role_id?: string | null | undefined;
  enforced: boolean;
}

/** Why a sign-in did not finish. The sign-in page turns the code into a sentence. */
export class SsoError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.name = "SsoError";
    this.code = code;
  }
}

const STATE_MINUTES = 10;
const TIMEOUT_MS = 8_000;
const trimSlash = (url: string) => url.replace(/\/+$/, "");
const base64url = (data: Buffer) => data.toString("base64url");

export const callbackUrl = (config: Config) => `${trimSlash(config.webOrigin)}/v1/staff/sso/callback`;

/** An address the server is about to call: public https, unless development allows otherwise. */
async function safeUrl(raw: string, config: Config, deps: SsoDeps): Promise<URL> {
  const policy = { allowPrivate: config.webhooksAllowPrivateTargets };
  const url = parseWebhookUrl(raw, policy);
  if (deps.checkAddresses) await resolveWebhookTarget(url, policy);
  return url;
}

interface Provider {
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
}

/** Reads the provider's own description of itself and checks it is the provider that was named. */
async function discover(issuer: string, config: Config, deps: SsoDeps): Promise<Provider> {
  let document: Record<string, unknown>;
  try {
    const url = await safeUrl(`${trimSlash(issuer)}/.well-known/openid-configuration`, config, deps);
    const response = await deps.fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!response.ok) throw new Error(`status ${response.status}`);
    document = (await response.json()) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof WebhookTargetError) throw new DomainError(422, "invalid_issuer", error.message);
    throw new DomainError(422, "provider_unreachable", "The identity provider did not answer at that address. Check the issuer address.");
  }
  if (typeof document.issuer !== "string" || trimSlash(document.issuer) !== trimSlash(issuer)) {
    throw new DomainError(422, "issuer_mismatch", "The provider at that address calls itself something else. Copy the issuer address exactly as the provider shows it.");
  }
  const provider: Partial<Provider> = {};
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"] as const) {
    const value = document[key];
    if (typeof value !== "string") throw new DomainError(422, "provider_incomplete", "The provider's description of itself is missing something this needs.");
    try {
      await safeUrl(value, config, deps);
    } catch {
      throw new DomainError(422, "provider_incomplete", "The provider points at an address this cannot use.");
    }
    provider[key] = value;
  }
  return provider as Provider;
}

// ---- Settings ----------------------------------------------------------------

const VISIBLE = `issuer, client_id, email_domains, enabled, auto_provision, default_desks, default_custom_role_id, enforced, updated_at, last_sign_in_at`;

export async function getConnection(tx: Tx, config: Config) {
  const { rows } = await tx.query(`SELECT ${VISIBLE} FROM sso_connections`);
  const slug = await tx.query<{ slug: string }>("SELECT slug FROM workspaces");
  return {
    connection: rows[0] ?? null,
    // What the administrator registers with the provider, and gives to their team.
    callback_url: callbackUrl(config),
    sign_in_url: `${trimSlash(config.webOrigin)}/v1/staff/sso/start?workspace=${slug.rows[0]!.slug}`,
  };
}

export async function saveConnection(pool: Pool, config: Config, deps: SsoDeps, actor: Actor, input: ConnectionInput) {
  const domains = cleanDomains(input.email_domains);
  if (domains.length === 0) throw new DomainError(422, "domain_required", "Say which email domains may sign in this way.");
  let issuer: string;
  try {
    issuer = trimSlash(parseWebhookUrl(input.issuer.trim(), { allowPrivate: config.webhooksAllowPrivateTargets }).toString());
  } catch (error) {
    throw new DomainError(422, "invalid_issuer", error instanceof Error ? error.message : "That is not an address this can use.");
  }
  // Nothing is saved unless the provider answers and is who it says it is.
  await discover(issuer, config, deps);

  return withWorkspace(
    pool,
    actor.workspaceId,
    async (tx) => {
      const existing = await tx.query<{ enforced: boolean }>("SELECT enforced FROM sso_connections FOR UPDATE");
      if (!existing.rows[0] && !input.client_secret) throw new DomainError(422, "secret_required", "Enter the client secret the provider gave you.");
      if (input.default_custom_role_id && (await tx.query("SELECT 1 FROM roles WHERE id = $1", [input.default_custom_role_id])).rowCount === 0) {
        throw new DomainError(404, "role_not_found", "That role does not exist.");
      }
      if (input.default_desks.includes("employee") && !(await tx.query<{ on: boolean }>("SELECT employee_desk AS on FROM workspaces")).rows[0]!.on) {
        throw new DomainError(422, "desk_not_enabled", "Turn on the employee desk first.");
      }
      const secret = input.client_secret ? encryptSecret(input.client_secret, config.secretsKey) : null;
      const values = [actor.workspaceId, issuer, input.client_id.trim(), domains, input.enabled, input.auto_provision, [...new Set(input.default_desks)].sort(), input.default_custom_role_id ?? null, input.enforced];
      if (existing.rows[0]) {
        // The secret is replaced only when a new one was typed.
        await tx.query(
          `UPDATE sso_connections SET issuer = $2, client_id = $3, email_domains = $4, enabled = $5, auto_provision = $6,
                  default_desks = $7, default_custom_role_id = $8, enforced = $9,
                  client_secret = COALESCE($10, client_secret), updated_at = now()
            WHERE workspace_id = $1`,
          [...values, secret],
        );
      } else {
        await tx.query(
          `INSERT INTO sso_connections (workspace_id, issuer, client_id, email_domains, enabled, auto_provision, default_desks, default_custom_role_id, enforced, client_secret)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [...values, secret],
        );
      }
      // What was set, never the secret.
      await tx.query(
        `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
         VALUES ($1, 'staff', $2, 'sso.updated', 'workspace', $1, $3)`,
        [actor.workspaceId, actor.membershipId, JSON.stringify({ issuer, domains, enabled: input.enabled, required: input.enforced, adds_people: input.auto_provision, secret_changed: secret !== null })],
      );
      return getConnection(tx, config);
    },
    { unscoped: true },
  );
}

export async function deleteConnection(tx: Tx, actor: Actor): Promise<void> {
  const removed = await tx.query("DELETE FROM sso_connections");
  if (removed.rowCount === 0) throw new DomainError(404, "not_configured", "Single sign-on is not set up.");
  await tx.query("DELETE FROM sso_states WHERE workspace_id = $1", [actor.workspaceId]);
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id)
     VALUES ($1, 'staff', $2, 'sso.removed', 'workspace', $1)`,
    [actor.workspaceId, actor.membershipId],
  );
}

// ---- Signing in ----------------------------------------------------------------

interface Stored {
  issuer: string;
  client_id: string;
  client_secret: string;
}
const connectionOf = (pool: Pool, workspaceId: string) =>
  withWorkspace(pool, workspaceId, (tx) => tx.query<Stored>("SELECT issuer, client_id, client_secret FROM sso_connections WHERE enabled"), { unscoped: true }).then(
    (found) => found.rows[0] ?? null,
  );

/** Works out which workspace someone means, sends nothing, and returns the provider's address to send them to. */
export async function startSso(pool: Pool, config: Config, deps: SsoDeps, input: { workspace?: string | undefined; email?: string | undefined }): Promise<string> {
  let workspaceId: string | undefined;
  if (input.workspace) {
    workspaceId = (await pool.query<{ workspace_id: string }>("SELECT * FROM sso_workspace_by_slug($1)", [input.workspace])).rows[0]?.workspace_id;
  } else if (input.email) {
    const domain = input.email.split("@")[1] ?? "";
    const found = await pool.query<{ workspace_id: string }>("SELECT * FROM sso_workspaces_for_domain($1)", [domain]);
    // Two workspaces at one domain: their own sign-in address says which.
    if (found.rows.length > 1) throw new SsoError("ask_for_link");
    workspaceId = found.rows[0]?.workspace_id;
  }
  if (!workspaceId) throw new SsoError("not_set_up");
  const connection = await connectionOf(pool, workspaceId);
  if (!connection) throw new SsoError("not_set_up");

  let provider: Provider;
  try {
    provider = await discover(connection.issuer, config, deps);
  } catch {
    throw new SsoError("provider_unreachable");
  }
  const state = randomToken();
  const nonce = randomToken();
  const verifier = base64url(Buffer.from(randomToken() + randomToken()));
  await pool.query("DELETE FROM sso_states WHERE expires_at < now()");
  await pool.query("INSERT INTO sso_states (state_hash, workspace_id, nonce, code_verifier, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))", [
    hashToken(state),
    workspaceId,
    nonce,
    verifier,
    STATE_MINUTES,
  ]);

  const url = new URL(provider.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", connection.client_id);
  url.searchParams.set("redirect_uri", callbackUrl(config));
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", base64url(createHash("sha256").update(verifier).digest()));
  url.searchParams.set("code_challenge_method", "S256");
  if (input.email) url.searchParams.set("login_hint", input.email);
  return url.toString();
}

/** The person has come back from the provider. Checks everything and starts their session. */
export async function finishSso(pool: Pool, config: Config, deps: SsoDeps, input: { code: string; state: string }): Promise<{ token: string; expiresAt: Date }> {
  // The state is spent before anything else, so it cannot be used twice even if what follows fails.
  const spent = await pool.query<{ workspace_id: string; nonce: string; code_verifier: string }>(
    "DELETE FROM sso_states WHERE state_hash = $1 AND expires_at > now() RETURNING workspace_id, nonce, code_verifier",
    [hashToken(input.state)],
  );
  const started = spent.rows[0];
  if (!started) throw new SsoError("expired");
  const connection = await connectionOf(pool, started.workspace_id);
  if (!connection) throw new SsoError("not_set_up");

  let claims: Record<string, unknown>;
  try {
    const provider = await discover(connection.issuer, config, deps);
    const response = await deps.fetch(await safeUrl(provider.token_endpoint, config, deps), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: callbackUrl(config),
        client_id: connection.client_id,
        client_secret: decryptSecret(connection.client_secret, config.secretsKey),
        code_verifier: started.code_verifier,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok) throw new Error(`token endpoint answered ${response.status}`);
    const tokens = (await response.json()) as { id_token?: unknown };
    if (typeof tokens.id_token !== "string") throw new Error("no id_token");

    const keys = await deps.fetch(await safeUrl(provider.jwks_uri, config, deps), { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
    if (!keys.ok) throw new Error(`keys answered ${keys.status}`);
    const verified = await jwtVerify(tokens.id_token, createLocalJWKSet((await keys.json()) as JSONWebKeySet), {
      issuer: [connection.issuer, `${connection.issuer}/`],
      audience: connection.client_id,
      // Signed with the provider's private key. A token "signed" with a shared secret, or not at all, is refused.
      algorithms: ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"],
    });
    claims = verified.payload as Record<string, unknown>;
  } catch (error) {
    console.error("single sign-on: the provider's answer was refused:", error instanceof Error ? error.message : error);
    throw new SsoError("provider_refused");
  }
  if (claims.nonce !== started.nonce) throw new SsoError("provider_refused");

  const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) throw new SsoError("no_email");
  // Some providers leave the claim out for addresses they own; "false" is the only refusal.
  if (claims.email_verified === false || claims.email_verified === "false") throw new SsoError("email_unverified");
  const name = typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : email.split("@")[0]!;

  const entered = await pool.query<{ staff_user_id: string | null; membership_id: string | null; outcome: string }>("SELECT * FROM sso_enter($1, $2, $3, $4)", [
    started.workspace_id,
    email,
    name,
    await hashPassword(randomToken()),
  ]);
  const result = entered.rows[0]!;
  if (result.outcome !== "signed_in" && result.outcome !== "provisioned") throw new SsoError(result.outcome);
  return createStaffSession(pool, { staffUserId: result.staff_user_id!, workspaceId: started.workspace_id, membershipId: result.membership_id! });
}
