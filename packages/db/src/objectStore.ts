import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { MediaExStore } from "./mediaExStore.ts";

// Where attachment bytes live. The platform talks to this interface only, so
// the store can be swapped (BUILD_SPEC.md section 6: MediaEX is a candidate)
// without touching upload, download or erasure logic.

export interface ObjectStore {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Deleting a key that does not exist is not an error. */
  delete(key: string): Promise<void>;
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY_PATTERN = new RegExp(`^${UUID}/${UUID}$`);

/** Keys are always <workspace id>/<attachment id>. */
export function attachmentStorageKey(workspaceId: string, attachmentId: string): string {
  return `${workspaceId}/${attachmentId}`;
}

/**
 * Development and single-server store: files on local disk. Private by
 * construction, because nothing serves this directory; every read goes
 * through an access-checked download route.
 */
export class LocalDiskStore implements ObjectStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string): string {
    // Keys are built by this platform, but a key is still never trusted as a path.
    if (!KEY_PATTERN.test(key)) throw new Error("Invalid storage key");
    return resolve(this.root, key);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data, { flag: "wx" });
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

/** The store configured for this environment. ATTACHMENTS_DIR is relative to the repository root. */
export function createObjectStore(): ObjectStore {
  const directory = process.env.ATTACHMENTS_DIR ?? ".data/attachments";
  const local = new LocalDiskStore(resolve(import.meta.dirname, "../../..", directory));
  if (process.env.ATTACHMENTS_STORE !== "mediaex") return local;
  return new MediaExStore(
    process.env.MEDIAEX_URL ?? "",
    process.env.MEDIAEX_API_KEY ?? "",
    process.env.MEDIAEX_BUCKET ?? "", local,
  );
}
