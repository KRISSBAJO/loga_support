// What a file is, decided from its bytes. The upload's filename and
// Content-Type header are never believed. Only the types below are accepted;
// anything that can carry script (HTML, SVG) or that cannot be identified is
// refused.

export interface DetectedType {
  contentType: string;
  extension: string;
}

const startsWith = (data: Buffer, bytes: number[], offset = 0) =>
  data.length >= offset + bytes.length && bytes.every((byte, index) => data[offset + index] === byte);
const ascii = (text: string) => [...text].map((character) => character.charCodeAt(0));

function isPlainText(data: Buffer): boolean {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return false;
  }
  // Control characters other than tab, line feed and carriage return mean binary.
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text);
}

export function detectFileType(data: Buffer): DetectedType | null {
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { contentType: "image/png", extension: "png" };
  if (startsWith(data, [0xff, 0xd8, 0xff])) return { contentType: "image/jpeg", extension: "jpg" };
  if (startsWith(data, ascii("GIF87a")) || startsWith(data, ascii("GIF89a"))) return { contentType: "image/gif", extension: "gif" };
  if (startsWith(data, ascii("RIFF")) && startsWith(data, ascii("WEBP"), 8)) return { contentType: "image/webp", extension: "webp" };
  if (startsWith(data, ascii("%PDF-"))) return { contentType: "application/pdf", extension: "pdf" };
  if (isPlainText(data)) return { contentType: "text/plain; charset=utf-8", extension: "txt" };
  return null;
}

const EXTENSION_ALIASES: Record<string, string[]> = { jpg: ["jpg", "jpeg"], txt: ["txt", "log", "csv", "md"] };

/**
 * A safe display name: no path, no control characters, and an extension that
 * matches what the file really is.
 */
export function safeFilename(requested: string | undefined, type: DetectedType): string {
  const base = (requested ?? "").split(/[\\/]/).pop() ?? "";
  let name = base.replace(/[^\w.\- ()]/g, "_").replace(/^\.+/, "").trim().slice(0, 120);
  if (!name) name = "file";
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const accepted = EXTENSION_ALIASES[type.extension] ?? [type.extension];
  return accepted.includes(extension) ? name : `${name}.${type.extension}`;
}
