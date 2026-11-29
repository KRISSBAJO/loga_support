import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

// What the API and the worker share for outbound webhooks: which addresses a
// delivery may be sent to, how a delivery is signed, and how it is sent.

// --- Secrets kept encrypted (AES-256-GCM) ------------------------------------------

function encryptionKey(base64Key: string): Buffer {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) throw new Error("SECRETS_KEY must be 32 bytes, base64-encoded");
  return key;
}

export function encryptSecret(plaintext: string, base64Key: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(base64Key), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(":");
}

export function decryptSecret(stored: string, base64Key: string): string {
  const [version, ivB64, tagB64, dataB64] = stored.split(":");
  if (version !== "v1" || !ivB64 || !tagB64 || !dataB64) throw new Error("Unrecognised secret format");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(base64Key), Buffer.from(ivB64, "base64"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64")), decipher.final()]).toString("utf8");
}

// --- Where a delivery may go ---------------------------------------------------------

export interface TargetPolicy {
  /** Development only: allows http and private addresses such as localhost. */
  allowPrivate: boolean;
}

/** Why an address was refused, in words an administrator can act on. */
export class WebhookTargetError extends Error {}

// Addresses that are never on the public internet. A webhook pointed at one of
// these would let a workspace make the platform call its own internal network.
const privateRanges = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  privateRanges.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127], // unspecified and loopback
  ["64:ff9b::", 96], // NAT64, which reaches IPv4 addresses
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  privateRanges.addSubnet(network, prefix, "ipv6");
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return privateRanges.check(address, "ipv4");
  if (family !== 6) return true;
  // An IPv4 address written as IPv6 (::ffff:10.0.0.1) is judged as the IPv4 address it is.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return privateRanges.check(mapped[1]!, "ipv4");
  return privateRanges.check(address, "ipv6");
}

/** Checks the address as written. Does not look anything up. */
export function parseWebhookUrl(raw: string, policy: TargetPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new WebhookTargetError("That is not a complete web address. It should start with https://");
  }
  if (url.protocol !== "https:" && !(policy.allowPrivate && url.protocol === "http:")) {
    throw new WebhookTargetError("The address must start with https://");
  }
  if (url.username || url.password) throw new WebhookTargetError("The address must not contain a user name or password.");
  const host = hostOf(url);
  if (isIP(host) && isPrivateAddress(host) && !policy.allowPrivate) {
    throw new WebhookTargetError("That address is on a private network. A webhook must go to a public address.");
  }
  return url;
}

const hostOf = (url: URL) => url.hostname.replace(/^\[|\]$/g, "");

/**
 * Finds the one address a delivery will connect to, and refuses a private one.
 * Run when an endpoint is registered and again for every delivery: the name
 * may point somewhere else by then.
 */
export async function resolveWebhookTarget(url: URL, policy: TargetPolicy): Promise<{ address: string; family: 4 | 6 }> {
  const host = hostOf(url);
  const literal = isIP(host);
  let candidates: { address: string; family: number }[];
  if (literal) {
    candidates = [{ address: host, family: literal }];
  } else {
    try {
      candidates = await lookup(host, { all: true });
    } catch {
      throw new WebhookTargetError(`${host} could not be found. Check the address.`);
    }
  }
  // Every address the name has must be public, so a name cannot hide a private one behind a public one.
  if (!policy.allowPrivate && candidates.some((candidate) => isPrivateAddress(candidate.address))) {
    throw new WebhookTargetError(`${host} points to a private network. A webhook must go to a public address.`);
  }
  const chosen = candidates[0];
  if (!chosen) throw new WebhookTargetError(`${host} could not be found. Check the address.`);
  return { address: chosen.address, family: chosen.family === 6 ? 6 : 4 };
}

// --- Signing ---------------------------------------------------------------------------

export const WEBHOOK_SIGNATURE_HEADER = "logasupport-signature";

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, so a receiver can also reject old deliveries. */
export function signWebhook(secret: string, body: string, timestamp: number): string {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

/** What a receiver does. Used by the tests, and mirrored in the integration docs. */
export function verifyWebhookSignature(secret: string, body: string, header: string, toleranceSeconds = 300, now = Date.now()): boolean {
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=") as [string, string]));
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || !parts.v1) return false;
  if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

// --- Sending -----------------------------------------------------------------------------

export interface WebhookResponse {
  status: number;
}

/**
 * POSTs the body to the address that was checked, not to whatever the name
 * resolves to a moment later. Redirects are not followed.
 */
export function postWebhook(
  url: URL,
  target: { address: string; family: 4 | 6 },
  headers: Record<string, string>,
  body: string,
  timeoutMs = 10_000,
): Promise<WebhookResponse> {
  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const request = client.request(
      url,
      {
        method: "POST",
        headers: { ...headers, "content-length": Buffer.byteLength(body).toString() },
        timeout: timeoutMs,
        // Pin the connection to the checked address. Node asks for one address or a list.
        lookup: ((_host: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
          if (options.all) callback(null, [{ address: target.address, family: target.family }]);
          else callback(null, target.address, target.family);
        }) as never,
      },
      (response) => {
        // The answer's content does not matter, only its status. Drain and drop it.
        response.resume();
        response.on("end", () => resolve({ status: response.statusCode ?? 0 }));
        response.on("error", reject);
      },
    );
    request.on("timeout", () => request.destroy(new Error(`No answer within ${Math.round(timeoutMs / 1000)} seconds`)));
    request.on("error", reject);
    request.end(body);
  });
}

// --- The events a workspace can subscribe to ----------------------------------------------

export const WEBHOOK_EVENTS = [
  { type: "ticket.created", label: "Request created", detail: "A customer or your application opened a request." },
  { type: "ticket.customer_replied", label: "Customer replied", detail: "The customer added a message, from the help center, the widget or by email." },
  { type: "ticket.reply_sent", label: "Reply sent", detail: "An agent replied to the customer. Internal notes are never sent." },
  { type: "ticket.assigned", label: "Owner or queue changed", detail: "The request was given to a teammate or moved to another queue." },
  { type: "ticket.resolved", label: "Request resolved", detail: "An agent marked the request resolved." },
  { type: "ticket.reopened", label: "Request reopened", detail: "The customer replied to a resolved request." },
] as const;

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]["type"];

export interface DeliverWebhookPayload {
  workspaceId: string;
  deliveryId: string;
}
