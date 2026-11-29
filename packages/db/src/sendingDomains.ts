import { generateKeyPairSync, randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { withWorkspace, type Pool, type Tx } from "./index.ts";
import { decryptSecret, encryptSecret } from "./webhooks.ts";

// A workspace's own address for the email its customers and employees get.
//
// The workspace is given a signing key (DKIM) and publishes the public half
// in its domain's DNS. Once that record is seen, mail goes out from its
// address, signed with the private half. Kept here because both the API (the
// settings) and the worker (the sending, and the daily re-check) need it.

/** Looks up a name's TXT records. Tests pass a stand-in for the network. */
export type TxtLookup = (name: string) => Promise<string[][]>;
// Bounded, so a name whose DNS does not answer cannot hold anything open.
const resolver = new Resolver({ timeout: 2_500, tries: 2 });
export const lookupTxt: TxtLookup = (name) => resolver.resolveTxt(name);

export interface DkimKey {
  selector: string;
  /** The public half, base64, as it goes after `p=` in DNS. */
  publicKey: string;
  /** The private half, encrypted for storage. */
  privateKeyEncrypted: string;
}

/** A new signing key for one workspace. */
export function newDkimKey(secretsKey: string): DkimKey {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    selector: `lxp${randomBytes(5).toString("hex")}`,
    publicKey: pair.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    privateKeyEncrypted: encryptSecret(pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString(), secretsKey),
  };
}

export const dkimRecordName = (selector: string, domain: string) => `${selector}._domainkey.${domain}`;
export const dkimRecordValue = (publicKey: string) => `v=DKIM1; k=rsa; p=${publicKey}`;

/** The `p=` of a DKIM record, with the spaces DNS editors like to add taken out. Null if it is not one. */
function publishedKey(record: string): string | null {
  const tags = new Map(
    record.split(";").map((part) => {
      const at = part.indexOf("=");
      return [part.slice(0, Math.max(at, 0)).trim().toLowerCase(), part.slice(at + 1).replace(/\s+/g, "")] as const;
    }),
  );
  return tags.has("p") ? tags.get("p")! : null;
}

export interface DkimClaim {
  domain: string;
  selector: string;
  publicKey: string;
}

/** `gone` is true when DNS answered and the key is not there, as against DNS not answering at all. */
export interface DkimProblem {
  message: string;
  gone: boolean;
}

/** Reads the domain's DNS for the key. Null when it is there. */
export async function checkDkim(lookup: TxtLookup, claim: DkimClaim): Promise<DkimProblem | null> {
  const name = dkimRecordName(claim.selector, claim.domain);
  let records: string[];
  try {
    // A key is too long for one DNS string; it comes back in pieces to be joined.
    records = (await lookup(name)).map((pieces) => pieces.join(""));
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") {
      return { gone: true, message: `No TXT record was found at ${name}. A new record can take up to an hour to be seen.` };
    }
    return { gone: false, message: `The DNS for ${claim.domain} could not be read just now. Try again in a few minutes.` };
  }
  const keys = records.map(publishedKey).filter((key): key is string => key !== null);
  if (keys.includes(claim.publicKey)) return null;
  return {
    gone: true,
    message:
      keys.length > 0
        ? `The TXT record at ${name} holds a different key. Copy the value shown here exactly, all of it.`
        : `No TXT record with the value shown here was found at ${name}. A new record can take up to an hour to be seen.`,
  };
}

/** How one email is sent as the company: its address, and the key that signs it. */
export interface SendingIdentity {
  address: string;
  domain: string;
  selector: string;
  /** PEM. Held only for as long as the email takes to send. */
  privateKey: string;
}

/** The workspace's own address, if it has proven one. */
export async function sendingIdentity(tx: Tx, secretsKey: string): Promise<SendingIdentity | null> {
  const { rows } = await tx.query<{ domain: string; local_part: string; dkim_selector: string; dkim_private_key: string }>(
    "SELECT domain::text AS domain, local_part, dkim_selector, dkim_private_key FROM sending_domains WHERE verified_at IS NOT NULL",
  );
  const found = rows[0];
  if (!found) return null;
  return {
    address: `${found.local_part}@${found.domain}`,
    domain: found.domain,
    selector: found.dkim_selector,
    privateKey: decryptSecret(found.dkim_private_key, secretsKey),
  };
}

/**
 * The worker's daily look at every proven address. One whose key has gone
 * from DNS stops being used, so the workspace's mail goes out from the shared
 * address again instead of failing the receiver's checks. DNS not answering
 * changes nothing. Returns how many lapsed.
 */
export async function recheckSendingDomains(pool: Pool, lookup: TxtLookup = lookupTxt): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let lapsed = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    const claim = await withWorkspace(pool, workspaceId, async (tx) => {
      const { rows } = await tx.query<{ domain: string; selector: string; public_key: string }>(
        "SELECT domain::text AS domain, dkim_selector AS selector, dkim_public_key AS public_key FROM sending_domains WHERE verified_at IS NOT NULL",
      );
      return rows[0] ? { domain: rows[0].domain, selector: rows[0].selector, publicKey: rows[0].public_key } : null;
    });
    if (!claim) continue;
    const problem = await checkDkim(lookup, claim);
    await withWorkspace(pool, workspaceId, async (tx) => {
      if (!problem?.gone) {
        // Still there, or DNS did not say. A note of when it was last seen, and nothing else.
        if (!problem) await tx.query("UPDATE sending_domains SET last_checked_at = now() WHERE dkim_selector = $1", [claim.selector]);
        return;
      }
      const dropped = await tx.query(
        `UPDATE sending_domains SET verified_at = NULL, last_checked_at = now(), last_check_error = $2
          WHERE dkim_selector = $1 AND verified_at IS NOT NULL`,
        [claim.selector, `This address stopped being used because its record went missing. ${problem.message}`],
      );
      if (!dropped.rowCount) return;
      lapsed += 1;
      await tx.query(
        `INSERT INTO audit_log (workspace_id, actor_type, action, target_type, target_id, data)
         VALUES ($1, 'system', 'sending_domain.lapsed', 'workspace', $1, $2)`,
        [workspaceId, JSON.stringify({ domain: claim.domain })],
      );
    });
  }
  return lapsed;
}
