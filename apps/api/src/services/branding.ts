import { createHash, randomUUID } from "node:crypto";
import type { ObjectStore, Tx } from "@logaxp/db";
import { DomainError } from "../lib/errors.ts";
import { detectFileType } from "../lib/fileType.ts";

// Branding: the accent colour, opening line and logo a workspace's customers
// see in its help center and widget. Changes are administrator actions and are
// audited. The logo is public by nature: anyone who can open the help center
// can see it.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const MAX_LOGO_BYTES = 512 * 1024;
/** Photographic and flat image types only. SVG can carry script, so it is not accepted. */
const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

async function audit(tx: Tx, actor: Actor, action: string, data: object = {}) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)`,
    [actor.workspaceId, actor.membershipId, action, JSON.stringify(data)],
  );
}

interface BrandRow {
  brand_color: string | null;
  brand_greeting: string | null;
  brand_logo_key: string | null;
  brand_logo_type: string | null;
}

const row = async (tx: Tx) =>
  (await tx.query<BrandRow>("SELECT brand_color, brand_greeting, brand_logo_key, brand_logo_type FROM workspaces")).rows[0]!;

/** Changes whenever the logo does, so a browser never shows a stale one from its cache. */
const logoVersion = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 12);

/**
 * What the help center needs to dress itself. `logoPath` is the route the logo
 * is served from for whoever is asking: customers and administrators reach it
 * on different hosts.
 */
export async function brandFor(tx: Tx, logoPath: string) {
  const brand = await row(tx);
  return {
    color: brand.brand_color,
    greeting: brand.brand_greeting,
    logo_url: brand.brand_logo_key ? `${logoPath}?v=${logoVersion(brand.brand_logo_key)}` : null,
  };
}

export async function updateBranding(
  tx: Tx,
  actor: Actor,
  change: { color?: string | null | undefined; greeting?: string | null | undefined },
): Promise<void> {
  if (change.color !== undefined) {
    await tx.query("UPDATE workspaces SET brand_color = $1", [change.color]);
  }
  if (change.greeting !== undefined) {
    await tx.query("UPDATE workspaces SET brand_greeting = $1", [change.greeting]);
  }
  await audit(tx, actor, "branding.updated", { fields: Object.keys(change) });
}

/** Stores a new logo and forgets the old one. The image type is decided from its bytes. */
export async function setLogo(tx: Tx, store: ObjectStore, actor: Actor, data: Buffer): Promise<void> {
  if (data.length === 0) throw new DomainError(422, "empty_file", "That file is empty.");
  if (data.length > MAX_LOGO_BYTES) {
    throw new DomainError(413, "logo_too_large", "A logo can be up to 512 KB. Try a smaller image.");
  }
  const type = detectFileType(data);
  if (!type || !LOGO_TYPES.has(type.contentType)) {
    throw new DomainError(415, "unsupported_logo", "Use a PNG, JPEG or WebP image for the logo.");
  }
  const previous = (await row(tx)).brand_logo_key;
  const key = `${actor.workspaceId}/${randomUUID()}`;
  await store.put(key, data);
  await tx.query("UPDATE workspaces SET brand_logo_key = $1, brand_logo_type = $2", [key, type.contentType]);
  if (previous) await store.delete(previous);
  await audit(tx, actor, "branding.logo_set", { type: type.contentType, bytes: data.length });
}

export async function removeLogo(tx: Tx, store: ObjectStore, actor: Actor): Promise<void> {
  const previous = (await row(tx)).brand_logo_key;
  if (!previous) return;
  await tx.query("UPDATE workspaces SET brand_logo_key = NULL, brand_logo_type = NULL");
  await store.delete(previous);
  await audit(tx, actor, "branding.logo_removed");
}

/** The logo's bytes, or null when the workspace has none. */
export async function readLogo(tx: Tx, store: ObjectStore): Promise<{ data: Buffer; contentType: string } | null> {
  const brand = await row(tx);
  if (!brand.brand_logo_key || !brand.brand_logo_type) return null;
  return { data: await store.get(brand.brand_logo_key), contentType: brand.brand_logo_type };
}
