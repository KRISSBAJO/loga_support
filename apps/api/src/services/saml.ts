import { X509Certificate } from "node:crypto";
import { generateServiceProviderMetadata, SAML, ValidateInResponseTo, type CacheItem, type CacheProvider, type Profile } from "@node-saml/node-saml";
import type { Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError } from "../lib/errors.ts";

// Single sign-on by SAML 2.0.
//
// Reading a provider's answer means checking a signature over XML, which has a
// long history of subtle holes. None of that is written here: it is done by
// @node-saml/node-saml. This file decides only what is asked of it:
//
//   * The assertion must be signed by the certificate the workspace gave.
//   * It must come from the provider the workspace named, and be addressed to
//     this workspace: each workspace has its own name (entity ID) and its own
//     address for answers, so an answer meant for one cannot be used at another.
//   * It must answer a request this server made in the last ten minutes. An
//     answer to no request (a sign-in started at the provider) is refused.
//   * An assertion is accepted once.
//
// What is remembered for that is kept in the database, not in this process,
// so it holds across restarts and across more than one server.

const REQUEST_MINUTES = 10;
const CLOCK_SKEW_MS = 60_000;

const origin = (config: Config) => config.webOrigin.replace(/\/+$/, "");
/** The names a workspace gives its provider: who it is, and where answers are sent. */
export const samlAddresses = (config: Config, slug: string) => ({
  entity_id: `${origin(config)}/v1/staff/sso/saml/${slug}`,
  acs_url: `${origin(config)}/v1/staff/sso/saml/${slug}/acs`,
  metadata_url: `${origin(config)}/v1/staff/sso/saml/${slug}`,
});

/**
 * A certificate as a provider hands it over, pasted with or without its
 * BEGIN and END lines, as one clean PEM. Refuses what is not a certificate,
 * and one that has expired.
 */
export function cleanCertificate(raw: string): string {
  const body = raw.replace(/-----(BEGIN|END) CERTIFICATE-----/g, "").replace(/\s+/g, "");
  const invalid = () => new DomainError(422, "invalid_certificate", "That is not a certificate. Paste the signing certificate from your provider, in the form that starts with -----BEGIN CERTIFICATE-----.");
  if (!/^[A-Za-z0-9+/]+=*$/.test(body) || body.length < 200) throw invalid();
  const pem = `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----`;
  let certificate: X509Certificate;
  try {
    certificate = new X509Certificate(pem);
  } catch {
    throw invalid();
  }
  if (new Date(certificate.validTo).getTime() < Date.now()) {
    throw new DomainError(422, "invalid_certificate", `That certificate expired on ${new Date(certificate.validTo).toISOString().slice(0, 10)}. Download the current one from your provider.`);
  }
  return pem;
}

/** When a stored certificate stops being valid, for the settings page to say so ahead of time. */
export function certificateExpiry(pem: string): string | null {
  try {
    return new Date(new X509Certificate(pem).validTo).toISOString();
  } catch {
    return null;
  }
}

/** The library's memory, kept in the database and confined to one workspace. */
class DatabaseCache implements CacheProvider {
  private readonly pool: Pool;
  private readonly workspaceId: string;
  constructor(pool: Pool, workspaceId: string) {
    this.pool = pool;
    this.workspaceId = workspaceId;
  }

  async saveAsync(key: string, value: string): Promise<CacheItem | null> {
    await this.pool.query("DELETE FROM saml_cache WHERE expires_at < now()");
    const saved = await this.pool.query<{ created_at: Date }>(
      `INSERT INTO saml_cache (workspace_id, key, value, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))
       ON CONFLICT (workspace_id, key) DO NOTHING RETURNING created_at`,
      [this.workspaceId, key, value, REQUEST_MINUTES],
    );
    return saved.rows[0] ? { value, createdAt: saved.rows[0].created_at.getTime() } : null;
  }

  async getAsync(key: string): Promise<string | null> {
    const found = await this.pool.query<{ value: string }>("SELECT value FROM saml_cache WHERE workspace_id = $1 AND key = $2 AND expires_at > now()", [this.workspaceId, key]);
    return found.rows[0]?.value ?? null;
  }

  async removeAsync(key: string | null): Promise<string | null> {
    return key === null ? null : this.consumeAsync(key);
  }

  /** Removes and returns in one statement, so two copies of one answer cannot both be accepted. */
  async consumeAsync(key: string): Promise<string | null> {
    const removed = await this.pool.query<{ value: string; live: boolean }>(
      "DELETE FROM saml_cache WHERE workspace_id = $1 AND key = $2 RETURNING value, expires_at > now() AS live",
      [this.workspaceId, key],
    );
    return removed.rows[0]?.live ? removed.rows[0].value : null;
  }

  async saveIfAbsentAsync(key: string, value: string, expiresAtMs: number): Promise<boolean> {
    const saved = await this.pool.query(
      `INSERT INTO saml_cache (workspace_id, key, value, expires_at) VALUES ($1, $2, $3, to_timestamp($4 / 1000.0))
       ON CONFLICT (workspace_id, key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, created_at = now()
         WHERE saml_cache.expires_at < now()`,
      [this.workspaceId, key, value, expiresAtMs],
    );
    return (saved.rowCount ?? 0) > 0;
  }
}

export interface SamlConnection {
  saml_entry_point: string;
  saml_idp_issuer: string;
  saml_idp_cert: string;
}

function samlFor(pool: Pool, config: Config, workspace: { id: string; slug: string }, connection: SamlConnection): SAML {
  const names = samlAddresses(config, workspace.slug);
  return new SAML({
    entryPoint: connection.saml_entry_point,
    idpIssuer: connection.saml_idp_issuer,
    idpCert: connection.saml_idp_cert,
    issuer: names.entity_id,
    callbackUrl: names.acs_url,
    audience: names.entity_id,
    // The assertion is what says who someone is, so that is what must be signed. Providers differ on
    // whether they also sign the envelope around it.
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: false,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: REQUEST_MINUTES * 60_000,
    rejectReplayedAssertions: true,
    cacheProvider: new DatabaseCache(pool, workspace.id),
    acceptedClockSkewMs: CLOCK_SKEW_MS,
    maxAssertionAgeMs: REQUEST_MINUTES * 60_000,
    signatureAlgorithm: "sha256",
    identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    // The provider decides how its people prove who they are; this asks for no particular way.
    disableRequestedAuthnContext: true,
  });
}

/** The provider's address to send someone to, carrying a request this server will recognise the answer to. */
export function samlSignInUrl(pool: Pool, config: Config, workspace: { id: string; slug: string }, connection: SamlConnection): Promise<string> {
  return samlFor(pool, config, workspace, connection).getAuthorizeUrlAsync("", {});
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : Array.isArray(value) && typeof value[0] === "string" ? value[0].trim() : "");

/** Who an accepted assertion says someone is. Providers name the same things differently. */
function identity(profile: Profile): { email: string; name: string } | null {
  const claims = "http://schemas.xmlsoap.org/ws/2005/05/identity/claims";
  const candidates = [profile.email, profile.mail, profile["urn:oid:0.9.2342.19200300.100.1.3"], profile[`${claims}/emailaddress`], profile.nameID];
  const email = candidates.map(text).find((value) => EMAIL.test(value) && value.length <= 254)?.toLowerCase();
  if (!email) return null;
  const given = text(profile.givenName) || text(profile.firstName) || text(profile["urn:oid:2.5.4.42"]) || text(profile[`${claims}/givenname`]);
  const family = text(profile.surname) || text(profile.lastName) || text(profile.sn) || text(profile["urn:oid:2.5.4.4"]) || text(profile[`${claims}/surname`]);
  const name = text(profile.displayName) || text(profile["urn:oid:2.16.840.1.113730.3.1.241"]) || text(profile[`${claims}/name`]) || [given, family].filter(Boolean).join(" ");
  return { email, name: (EMAIL.test(name) ? "" : name) || email.split("@")[0]! };
}

/**
 * Checks a provider's answer. Returns who it vouches for, or null if it
 * vouches for nobody usable. Throws if the answer is not to be believed; the
 * reason is logged for the workspace's administrator to be told about, and
 * never shown to whoever sent it.
 */
export async function readSamlAnswer(
  pool: Pool,
  config: Config,
  workspace: { id: string; slug: string },
  connection: SamlConnection,
  samlResponse: string,
): Promise<{ email: string; name: string } | null> {
  const { profile, loggedOut } = await samlFor(pool, config, workspace, connection).validatePostResponseAsync({ SAMLResponse: samlResponse });
  if (loggedOut || !profile) return null;
  return identity(profile);
}

/** What a provider can be pointed at to learn this workspace's names, instead of typing them. */
export function samlMetadata(config: Config, slug: string): string {
  const names = samlAddresses(config, slug);
  return generateServiceProviderMetadata({
    issuer: names.entity_id,
    callbackUrl: names.acs_url,
    identifierFormat: "urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress",
    wantAssertionsSigned: true,
  });
}
