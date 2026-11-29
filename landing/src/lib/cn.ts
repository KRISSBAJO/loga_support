type ClassPart = string | false | null | undefined;

/** Joins class names, skipping falsy parts. */
export function cn(...parts: ClassPart[]): string {
  return parts.filter(Boolean).join(' ');
}
