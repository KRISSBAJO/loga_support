import { createHmac, timingSafeEqual } from "node:crypto";

// Short-lived signed download links. A link is created only after an access
// check, names one attachment in one workspace, and expires in minutes. The
// download host holds no session, so the signature is the whole authority.

export const DOWNLOAD_LINK_SECONDS = 5 * 60;

function linkKey(secretsKey: string): Buffer {
  // A key used for nothing else, derived from the platform's secret.
  return createHmac("sha256", Buffer.from(secretsKey, "base64")).update("attachment-link-v1").digest();
}

function signature(secretsKey: string, workspaceId: string, attachmentId: string, expires: number): string {
  return createHmac("sha256", linkKey(secretsKey)).update(`${workspaceId}.${attachmentId}.${expires}`).digest("base64url");
}

export function signedDownloadUrl(
  options: { baseUrl: string; secretsKey: string },
  workspaceId: string,
  attachmentId: string,
  now = Date.now(),
): { url: string; expires_at: string } {
  const expires = Math.floor(now / 1000) + DOWNLOAD_LINK_SECONDS;
  const query = new URLSearchParams({
    w: workspaceId,
    exp: String(expires),
    sig: signature(options.secretsKey, workspaceId, attachmentId, expires),
  });
  return {
    url: `${options.baseUrl}/a/${attachmentId}?${query.toString()}`,
    expires_at: new Date(expires * 1000).toISOString(),
  };
}

export function verifyDownloadLink(
  secretsKey: string,
  link: { workspaceId: string; attachmentId: string; expires: number; signature: string },
  now = Date.now(),
): boolean {
  if (!Number.isInteger(link.expires) || link.expires * 1000 < now) return false;
  const expected = Buffer.from(signature(secretsKey, link.workspaceId, link.attachmentId, link.expires));
  const given = Buffer.from(link.signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}
