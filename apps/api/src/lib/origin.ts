import type { FastifyRequest } from "fastify";
import type { Config } from "../config.ts";

/**
 * Whether a request that changes something came from a page of ours, not from
 * another site riding on the person's cookie.
 *
 * Ours is the configured web address, or the address the request itself was
 * sent to: the same desk can be reached at more than one (a product domain and
 * a test address, say), and a page always talks to its own. Another site's page
 * sends its own Origin, which matches neither, and a browser will not let it
 * claim a different one. A request with no Origin (a native app, a server) is
 * not a browser on someone's behalf and is let through to sign-in as before.
 */
export function fromOurOrigin(request: FastifyRequest, config: Config): boolean {
  const origin = request.headers.origin;
  if (!origin || origin === config.webOrigin) return true;
  let host: string;
  try {
    host = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }
  const forwarded = request.headers["x-forwarded-host"];
  const addressed = [request.headers.host, ...(Array.isArray(forwarded) ? forwarded : forwarded ? forwarded.split(",") : [])]
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim().toLowerCase());
  return addressed.includes(host);
}
