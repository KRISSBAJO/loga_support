import { randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import type { Tx } from "@logaxp/db";
import type { Config } from "../config.ts";
import { DomainError } from "../lib/errors.ts";

// A workspace's own address for its customer help center.
//
// Saving a name only claims it. It serves nothing until the workspace has
// published a TXT record holding the value it was given here, which only
// someone who controls the domain's DNS can do. Sending the name's traffic to
// this application, and its certificate, are done at the host.

/** Looks up a name's TXT records. Tests pass a stand-in for the network. */
export type TxtLookup = (name: string) => Promise<string[][]>;
// Bounded, so a name whose DNS does not answer cannot hold a request open.
const resolver = new Resolver({ timeout: 2_500, tries: 2 });
export const lookupTxt: TxtLookup = (name) => resolver.resolveTxt(name);

const HOSTNAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
const RECORD_LABEL = "_logasupport";
const RECORD_PREFIX = "logasupport-verify=";

const withoutPort = (host: string) => host.replace(/:\d+$/, "").toLowerCase();
const hostOf = (address: string) => {
  try {
    return new URL(address).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/** The names this application itself lives on. Nobody may claim one, or a name beneath one. */
function ownNames(config: Config): string[] {
  return [
    withoutPort(config.portalBaseDomain),
    withoutPort(config.employeePortalBaseDomain),
    withoutPort(config.inboundEmailDomain),
    hostOf(config.webOrigin),
    hostOf(config.attachmentsBaseUrl),
  ].filter((name): name is string => !!name && name !== "localhost");
}

/** A hostname as it was meant, or a refusal that says what is wrong with it. */
export function cleanHostname(raw: string, config: Config): string {
  const hostname = raw.trim().toLowerCase().replace(/\.$/, "");
  if (/[/:@\s]/.test(hostname)) {
    throw new DomainError(422, "invalid_domain", "Give the name alone, such as help.example.com, with no https:// and no path.");
  }
  if (!HOSTNAME.test(hostname)) throw new DomainError(422, "invalid_domain", "That is not a domain name. It should look like help.example.com.");
  if (ownNames(config).some((own) => hostname === own || hostname.endsWith(`.${own}`))) {
    throw new DomainError(422, "invalid_domain", "That name belongs to this service. Use a domain of your own.");
  }
  return hostname;
}

interface DomainRow {
  hostname: string;
  verification_token: string;
  verified_at: Date | null;
  last_checked_at: Date | null;
  last_check_error: string | null;
  slug: string;
}

const txtName = (hostname: string) => `${RECORD_LABEL}.${hostname}`;
const txtValue = (token: string) => `${RECORD_PREFIX}${token}`;

async function row(tx: Tx): Promise<DomainRow | null> {
  const { rows } = await tx.query<DomainRow>(
    `SELECT d.hostname::text AS hostname, d.verification_token, d.verified_at, d.last_checked_at, d.last_check_error, w.slug::text AS slug
       FROM custom_domains d JOIN workspaces w ON w.id = d.workspace_id`,
  );
  return rows[0] ?? null;
}

/** What the settings page shows: the domain, where it stands, and the two DNS records to publish. */
export async function domainOverview(tx: Tx, config: Config) {
  const slug = (await tx.query<{ slug: string }>("SELECT slug::text AS slug FROM workspaces")).rows[0]!.slug;
  const found = await row(tx);
  return {
    default_url: `${config.portalScheme}://${slug}.${config.portalBaseDomain}`,
    domain: found && {
      hostname: found.hostname,
      verified_at: found.verified_at,
      last_checked_at: found.last_checked_at,
      last_check_error: found.last_check_error,
      records: [
        // Shows the domain is theirs. This is the one the check reads.
        { purpose: "ownership", type: "TXT", name: txtName(found.hostname), value: txtValue(found.verification_token) },
        // Sends the name's visitors here.
        { purpose: "traffic", type: "CNAME", name: found.hostname, value: `${slug}.${withoutPort(config.portalBaseDomain)}` },
      ],
    },
  };
}

async function audit(tx: Tx, staff: { workspaceId: string; membershipId: string }, action: string, hostname: string) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)`,
    [staff.workspaceId, staff.membershipId, action, JSON.stringify({ domain: hostname })],
  );
}

/** Claims a name. A different name from the one held starts again, unverified, with a new value to publish. */
export async function saveDomain(tx: Tx, config: Config, staff: { workspaceId: string; membershipId: string }, raw: string): Promise<void> {
  const hostname = cleanHostname(raw, config);
  const before = await row(tx);
  if (before?.hostname === hostname) return;
  if (before) await audit(tx, staff, "domain.removed", before.hostname);
  await tx.query(
    `INSERT INTO custom_domains (workspace_id, hostname, verification_token) VALUES ($1, $2, $3)
     ON CONFLICT (workspace_id) DO UPDATE
       SET hostname = EXCLUDED.hostname, verification_token = EXCLUDED.verification_token,
           verified_at = NULL, last_checked_at = NULL, last_check_error = NULL, created_at = now()`,
    [staff.workspaceId, hostname, randomBytes(20).toString("hex")],
  );
  await audit(tx, staff, "domain.added", hostname);
}

export async function removeDomain(tx: Tx, staff: { workspaceId: string; membershipId: string }): Promise<void> {
  const removed = await tx.query<{ hostname: string }>("DELETE FROM custom_domains RETURNING hostname::text AS hostname");
  if (removed.rows[0]) await audit(tx, staff, "domain.removed", removed.rows[0].hostname);
}

/** The claim to check, read before the network is asked so no transaction waits on DNS. */
export async function pendingClaim(tx: Tx): Promise<{ hostname: string; token: string } | null> {
  const found = await row(tx);
  if (!found) throw new DomainError(404, "not_found", "No domain has been added.");
  return found.verified_at ? null : { hostname: found.hostname, token: found.verification_token };
}

/** Reads the domain's DNS. Null when the record is there; otherwise what to tell the administrator. */
export async function checkOwnership(lookup: TxtLookup, claim: { hostname: string; token: string }): Promise<string | null> {
  const name = txtName(claim.hostname);
  let records: string[];
  try {
    // A long value is published in pieces; DNS hands them back as an array to be joined.
    records = (await lookup(name)).map((pieces) => pieces.join("").trim());
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") {
      return `No TXT record was found at ${name}. A new record can take up to an hour to be seen.`;
    }
    return `The DNS for ${claim.hostname} could not be read just now. Try again in a few minutes.`;
  }
  if (records.includes(txtValue(claim.token))) return null;
  return records.some((record) => record.startsWith(RECORD_PREFIX))
    ? `The TXT record at ${name} holds a different value. Copy the value shown here exactly.`
    : `No TXT record with the value shown here was found at ${name}. A new record can take up to an hour to be seen.`;
}

/** Writes down what a check found. Refuses a name another workspace has already shown is theirs. */
export async function recordCheck(
  tx: Tx,
  staff: { workspaceId: string; membershipId: string },
  claim: { hostname: string; token: string },
  problem: string | null,
): Promise<void> {
  if (problem) {
    await tx.query("UPDATE custom_domains SET last_checked_at = now(), last_check_error = $1 WHERE verification_token = $2", [problem, claim.token]);
    return;
  }
  let updated;
  try {
    updated = await tx.query(
      `UPDATE custom_domains SET verified_at = now(), last_checked_at = now(), last_check_error = NULL
        WHERE verification_token = $1 AND verified_at IS NULL`,
      [claim.token],
    );
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
    throw new DomainError(409, "domain_in_use", "Another workspace is already using that domain.");
  }
  // The claim was changed or removed while DNS was being read: nothing to record.
  if (updated.rowCount) await audit(tx, staff, "domain.verified", claim.hostname);
}
