import { withWorkspace, type Pool } from "./index.ts";
import type { ObjectStore } from "./objectStore.ts";
import { lookupTxt, type DkimProblem, type TxtLookup } from "./sendingDomains.ts";

// Things the worker looks after on a timer: custom domains whose proof may
// have gone, and uploads nobody ever sent.

// --- Custom domains ----------------------------------------------------------

const RECORD_LABEL = "_logasupport";
const RECORD_PREFIX = "logasupport-verify=";
export const domainRecordName = (hostname: string) => `${RECORD_LABEL}.${hostname}`;
export const domainRecordValue = (token: string) => `${RECORD_PREFIX}${token}`;

/** A proven domain whose record is missing keeps serving for this long, so a tidied-away record can be put back. */
export const CUSTOM_DOMAIN_GRACE_DAYS = 3;

export interface DomainClaim {
  hostname: string;
  token: string;
}

/**
 * Reads a domain's DNS for the value its workspace was given. Null when it is
 * there. `gone` is true when DNS answered and it is not, as against DNS not
 * answering at all.
 */
export async function checkDomainOwnership(lookup: TxtLookup, claim: DomainClaim): Promise<DkimProblem | null> {
  const name = domainRecordName(claim.hostname);
  let records: string[];
  try {
    // A long value is published in pieces; DNS hands them back as an array to be joined.
    records = (await lookup(name)).map((pieces) => pieces.join("").trim());
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOTFOUND" || code === "ENODATA") {
      return { gone: true, message: `No TXT record was found at ${name}. A new record can take up to an hour to be seen.` };
    }
    return { gone: false, message: `The DNS for ${claim.hostname} could not be read just now. Try again in a few minutes.` };
  }
  if (records.includes(domainRecordValue(claim.token))) return null;
  return {
    gone: true,
    message: records.some((record) => record.startsWith(RECORD_PREFIX))
      ? `The TXT record at ${name} holds a different value. Copy the value shown here exactly.`
      : `No TXT record with the value shown here was found at ${name}. A new record can take up to an hour to be seen.`,
  };
}

/**
 * The worker's daily look at every proven custom domain. A domain whose
 * record has been missing for three days stops serving the help center, and
 * the name is free for whoever does control it. Before that the settings page
 * carries a warning. DNS not answering changes nothing. Returns how many
 * stopped.
 */
export async function recheckCustomDomains(pool: Pool, lookup: TxtLookup = lookupTxt): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let lapsed = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    const claim = await withWorkspace(pool, workspaceId, async (tx) => {
      const { rows } = await tx.query<{ hostname: string; token: string }>(
        "SELECT hostname::text AS hostname, verification_token AS token FROM custom_domains WHERE verified_at IS NOT NULL",
      );
      return rows[0] ?? null;
    });
    if (!claim) continue;
    const problem = await checkDomainOwnership(lookup, claim);
    if (problem && !problem.gone) continue;
    await withWorkspace(pool, workspaceId, async (tx) => {
      // The token names this exact claim: one changed while DNS was being read is left alone.
      if (!problem) {
        await tx.query(
          "UPDATE custom_domains SET last_checked_at = now(), missing_since = NULL, last_check_error = NULL WHERE verification_token = $1 AND verified_at IS NOT NULL",
          [claim.token],
        );
        return;
      }
      const name = domainRecordName(claim.hostname);
      const dropped = await tx.query(
        `UPDATE custom_domains
            SET verified_at = NULL, missing_since = NULL, last_checked_at = now(), last_check_error = $2
          WHERE verification_token = $1 AND verified_at IS NOT NULL
            AND missing_since <= now() - make_interval(days => $3)`,
        [claim.token, `This domain stopped serving your help center because the TXT record at ${name} was missing for ${CUSTOM_DOMAIN_GRACE_DAYS} days. Put the record back and check again.`, CUSTOM_DOMAIN_GRACE_DAYS],
      );
      if (dropped.rowCount) {
        lapsed += 1;
        await tx.query(
          `INSERT INTO audit_log (workspace_id, actor_type, action, target_type, target_id, data)
           VALUES ($1, 'system', 'domain.lapsed', 'workspace', $1, $2)`,
          [workspaceId, JSON.stringify({ domain: claim.hostname })],
        );
        return;
      }
      await tx.query(
        `UPDATE custom_domains
            SET missing_since = COALESCE(missing_since, now()), last_checked_at = now(), last_check_error = $2
          WHERE verification_token = $1 AND verified_at IS NOT NULL`,
        [claim.token, `The TXT record at ${name} that shows this domain is yours has gone missing. Put it back, or the domain will stop serving your help center ${CUSTOM_DOMAIN_GRACE_DAYS} days after it was first missed.`],
      );
    });
  }
  return lapsed;
}

// --- The public demo ---------------------------------------------------------

/** Moves the demo workspace's dates forward so it does not grow old. Returns the days moved. */
export async function refreshDemoWorkspace(pool: Pool): Promise<number> {
  return (await pool.query<{ days: number }>("SELECT refresh_demo_workspace() AS days")).rows[0]?.days ?? 0;
}

// --- Uploads nobody sent -----------------------------------------------------

/** A file uploaded to a reply box and never sent is kept this long. */
export const ABANDONED_UPLOAD_HOURS = 24;

/**
 * Removes files that were uploaded and never attached to a message: the
 * reply was abandoned, or the tab was closed. The record goes first and the
 * stored file after, so a failure leaves a file without a record, never a
 * record pointing at nothing. Returns how many files went.
 */
export async function sweepAbandonedUploads(pool: Pool, store: ObjectStore): Promise<number> {
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");
  let removed = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    // Bounded, so one workspace with a backlog cannot hold the others up: it carries on next time.
    const keys = await withWorkspace(pool, workspaceId, async (tx) => {
      const gone = await tx.query<{ storage_key: string }>(
        `DELETE FROM attachments
          WHERE id IN (SELECT id FROM attachments
                        WHERE ticket_id IS NULL AND created_at < now() - make_interval(hours => $1)
                        ORDER BY created_at LIMIT 500)
        RETURNING storage_key`,
        [ABANDONED_UPLOAD_HOURS],
      );
      return gone.rows.map((row) => row.storage_key);
    });
    for (const key of keys) {
      await store.delete(key).catch((error: unknown) => console.error(`could not delete the stored file ${key}:`, error));
    }
    removed += keys.length;
  }
  return removed;
}
