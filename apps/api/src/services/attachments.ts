import { createHash, randomUUID } from "node:crypto";
import {
  attachmentStorageKey,
  enqueueJob,
  JOBS,
  type ObjectStore,
  type ScanAttachmentPayload,
  type Tx,
} from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { detectFileType, safeFilename } from "../lib/fileType.ts";

// Attachments. A file is uploaded, checked, and stored; then linked to the
// message it is sent with. It inherits that message's audience: a file on a
// team-only note is team-only. Nothing can be downloaded until it has been
// scanned and found clean.

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 5;

export type Uploader = { type: "staff"; membershipId: string } | { type: "contact"; contactId: string };

export interface AttachmentSummary {
  id: string;
  filename: string;
  content_type: string;
  size_bytes: number;
  scan_status: "pending" | "clean" | "quarantined";
}

const SUMMARY_COLUMNS = "id, filename, content_type, size_bytes, scan_status";
const uploaderColumn = (uploader: Uploader) =>
  uploader.type === "staff" ? "uploaded_by_membership_id" : "uploaded_by_contact_id";
const uploaderId = (uploader: Uploader) => (uploader.type === "staff" ? uploader.membershipId : uploader.contactId);

/** Checks and stores an upload. It is not attached to anything yet. */
export async function storeUpload(
  tx: Tx,
  store: ObjectStore,
  input: { workspaceId: string; uploader: Uploader; filename: string | undefined; data: Buffer },
): Promise<AttachmentSummary> {
  if (input.data.length === 0) throw new DomainError(422, "empty_file", "The file is empty.");
  if (input.data.length > MAX_ATTACHMENT_BYTES) {
    throw new DomainError(413, "file_too_large", "Files can be at most 10 MB.");
  }
  const type = detectFileType(input.data);
  if (!type) {
    throw new DomainError(
      422,
      "unsupported_file_type",
      "This kind of file cannot be attached. Images (PNG, JPEG, GIF, WebP), PDFs and plain text files are accepted.",
    );
  }

  const id = randomUUID();
  const storageKey = attachmentStorageKey(input.workspaceId, id);
  // If the transaction later fails, this file is left without a row. It is
  // unreachable (nothing links to it) and is removed by a storage sweep.
  await store.put(storageKey, input.data);

  const inserted = await tx.query<AttachmentSummary>(
    `INSERT INTO attachments
       (id, workspace_id, ${uploaderColumn(input.uploader)}, filename, content_type, size_bytes, sha256, storage_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${SUMMARY_COLUMNS}`,
    [
      id,
      input.workspaceId,
      uploaderId(input.uploader),
      safeFilename(input.filename, type),
      type.contentType,
      input.data.length,
      createHash("sha256").update(input.data).digest("hex"),
      storageKey,
    ],
  );
  const payload: ScanAttachmentPayload = { workspaceId: input.workspaceId, attachmentId: id };
  await enqueueJob(tx, JOBS.scanAttachment, payload);
  return inserted.rows[0]!;
}

/**
 * Attaches uploads to a message. Only the uploader's own, still-unattached
 * files can be attached, so an ID learned elsewhere is useless.
 */
export async function linkAttachments(
  tx: Tx,
  input: { ticketId: string; messageId: string; attachmentIds: string[] | undefined; uploader: Uploader },
): Promise<void> {
  const ids = [...new Set(input.attachmentIds ?? [])];
  if (ids.length === 0) return;
  if (ids.length > MAX_ATTACHMENTS_PER_MESSAGE) {
    throw new DomainError(422, "too_many_attachments", `A message can carry at most ${MAX_ATTACHMENTS_PER_MESSAGE} files.`);
  }
  const linked = await tx.query(
    `UPDATE attachments
        SET ticket_id = $1, message_id = $2
      WHERE id = ANY($3::uuid[])
        AND message_id IS NULL
        AND ${uploaderColumn(input.uploader)} = $4`,
    [input.ticketId, input.messageId, ids, uploaderId(input.uploader)],
  );
  if (linked.rowCount !== ids.length) {
    throw new DomainError(422, "unknown_attachment", "One of the attached files could not be found. Please upload it again.");
  }
}

/** Attachments for a set of messages, keyed by message ID. */
export async function attachmentsByMessage(tx: Tx, messageIds: string[]): Promise<Map<string, AttachmentSummary[]>> {
  const grouped = new Map<string, AttachmentSummary[]>();
  if (messageIds.length === 0) return grouped;
  const { rows } = await tx.query<AttachmentSummary & { message_id: string }>(
    `SELECT message_id, ${SUMMARY_COLUMNS}
       FROM attachments
      WHERE message_id = ANY($1::uuid[])
      ORDER BY created_at, id`,
    [messageIds],
  );
  for (const { message_id: messageId, ...summary } of rows) {
    const list = grouped.get(messageId) ?? [];
    list.push(summary);
    grouped.set(messageId, list);
  }
  return grouped;
}

/** Refuses anything that has not been scanned and found clean. */
function assertDownloadable(attachment: { scan_status: string } | undefined): void {
  if (!attachment) throw notFound("Attachment");
  if (attachment.scan_status === "pending") {
    throw new DomainError(409, "attachment_not_ready", "This file is still being checked. Try again in a moment.");
  }
  if (attachment.scan_status !== "clean") {
    throw new DomainError(403, "attachment_quarantined", "This file was blocked by the security check.");
  }
}

/** An agent may download any attached file in their workspace, and their own pending uploads. */
export async function authorizeAgentDownload(tx: Tx, attachmentId: string, membershipId: string): Promise<void> {
  const { rows } = await tx.query<{ scan_status: string }>(
    `SELECT scan_status FROM attachments
      WHERE id = $1 AND (message_id IS NOT NULL OR uploaded_by_membership_id = $2)`,
    [attachmentId, membershipId],
  );
  assertDownloadable(rows[0]);
}

/**
 * A customer may download a file only if it sits on a public message of one
 * of their own requests, or is their own pending upload.
 */
export async function authorizeCustomerDownload(
  tx: Tx,
  customer: { contactId: string; verifiedEmail: string | null },
  attachmentId: string,
): Promise<void> {
  const { rows } = await tx.query<{ scan_status: string }>(
    `SELECT a.scan_status
       FROM attachments a
       LEFT JOIN messages m ON m.workspace_id = a.workspace_id AND m.id = a.message_id
       LEFT JOIN tickets t ON t.workspace_id = a.workspace_id AND t.id = a.ticket_id
       LEFT JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
      WHERE a.id = $1
        AND (
          (a.message_id IS NULL AND a.uploaded_by_contact_id = $2)
          OR (
            m.visibility = 'public'
            AND (t.contact_id = $2 OR ($3::citext IS NOT NULL AND c.email = $3::citext AND c.erased_at IS NULL))
          )
        )`,
    [attachmentId, customer.contactId, customer.verifiedEmail],
  );
  assertDownloadable(rows[0]);
}

/** What the download route needs once a signed link has been verified. */
export async function downloadTarget(tx: Tx, attachmentId: string) {
  const { rows } = await tx.query<{ filename: string; content_type: string; storage_key: string; scan_status: string }>(
    "SELECT filename, content_type, storage_key, scan_status FROM attachments WHERE id = $1",
    [attachmentId],
  );
  const attachment = rows[0];
  assertDownloadable(attachment);
  return attachment!;
}

/**
 * Deletes attachment rows and returns their storage keys. The caller removes
 * the files after its transaction commits, so a rollback loses nothing.
 */
export async function deleteAttachments(tx: Tx, where: string, params: unknown[]): Promise<string[]> {
  const { rows } = await tx.query<{ storage_key: string }>(
    `DELETE FROM attachments WHERE ${where} RETURNING storage_key`,
    params,
  );
  return rows.map((row) => row.storage_key);
}

/** Removes stored files, after the rows that pointed at them are gone. Failures are logged, not raised. */
export async function removeStoredFiles(store: ObjectStore, keys: string[]): Promise<void> {
  await Promise.all(
    keys.map((key) => store.delete(key).catch((error: unknown) => console.error("could not delete stored file", key, error))),
  );
}
