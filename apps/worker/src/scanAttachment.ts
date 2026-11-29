import { withWorkspace, type ObjectStore, type Pool, type ScanAttachmentPayload } from "@logaxp/db";

// Every upload is held back until it has been scanned. Only a file marked
// clean can be downloaded.

export interface Scanner {
  scan(data: Buffer): Promise<"clean" | "infected">;
}

/**
 * Put this text in a file to see it quarantined. It is harmless. (The usual
 * antivirus test file is not used: desktop antivirus blocks it on disk before
 * this code can read it.)
 */
export const QUARANTINE_TEST_MARKER = "LOGAXP-QUARANTINE-TEST-FILE";

/**
 * A stand-in, NOT a malware scanner. It flags only the test marker above,
 * which is enough to exercise the quarantine path end to end. Replace it with
 * a real engine (ClamAV or a scanning service) before accepting files from
 * people you do not know; the interface above is all that has to be met.
 */
export const standInScanner: Scanner = {
  async scan(data) {
    return data.includes(QUARANTINE_TEST_MARKER) ? "infected" : "clean";
  },
};

export async function scanAttachment(
  pool: Pool,
  store: ObjectStore,
  scanner: Scanner,
  payload: ScanAttachmentPayload,
): Promise<"clean" | "quarantined" | "skipped"> {
  const pending = await withWorkspace(pool, payload.workspaceId, (tx) =>
    tx.query<{ storage_key: string }>("SELECT storage_key FROM attachments WHERE id = $1 AND scan_status = 'pending'", [
      payload.attachmentId,
    ]),
  );
  const attachment = pending.rows[0];
  // Already scanned, or erased before the scan ran.
  if (!attachment) return "skipped";

  const verdict = (await scanner.scan(await store.get(attachment.storage_key))) === "clean" ? "clean" : "quarantined";
  await withWorkspace(pool, payload.workspaceId, async (tx) => {
    const updated = await tx.query<{ ticket_id: string | null }>(
      "UPDATE attachments SET scan_status = $2 WHERE id = $1 AND scan_status = 'pending' RETURNING ticket_id",
      [payload.attachmentId, verdict],
    );
    // Tell open desks the file is ready (or blocked), if it is already on a ticket.
    const ticketId = updated.rows[0]?.ticket_id;
    if (ticketId) {
      await tx.query(
        `INSERT INTO ticket_events (workspace_id, ticket_id, type, actor_type, data)
         VALUES ($1, $2, 'attachment.scanned', 'system', $3)`,
        [payload.workspaceId, ticketId, JSON.stringify({ attachment_id: payload.attachmentId, scan_status: verdict })],
      );
    }
  });
  // A blocked file is kept out of reach, and its bytes are not kept at all.
  if (verdict === "quarantined") await store.delete(attachment.storage_key);
  return verdict;
}
