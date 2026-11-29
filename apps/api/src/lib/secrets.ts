import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret, hashToken, randomToken } from "@logaxp/db";

// How secrets are generated, stored and compared.
//   * Passwords: scrypt with a per-password salt.
//   * API keys and session tokens: high-entropy random values, stored as SHA-256.
//   * Signing secrets: must be recoverable for HMAC verification, so AES-256-GCM.

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keyLength: 64, maxmem: 128 * 1024 * 1024 };

function scryptAsync(password: string, salt: Buffer, params: typeof SCRYPT): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, params.keyLength, { N: params.N, r: params.r, p: params.p, maxmem: params.maxmem }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, saltB64, keyB64] = stored.split("$");
  if (scheme !== "scrypt" || !n || !r || !p || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const actual = await scryptAsync(password, Buffer.from(saltB64, "base64"), {
    ...SCRYPT,
    N: Number(n),
    r: Number(r),
    p: Number(p),
    keyLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// One definition of token hashing, shared with the worker.
export { hashToken, randomToken };

export function generateApiKey(environment: "production" | "sandbox"): { key: string; keyId: string } {
  const key = `lxp_sk_${environment}_${randomToken(24)}`;
  return { key, keyId: apiKeyId(key) };
}

/** A short, non-secret label so an administrator can tell keys apart. */
export function apiKeyId(key: string): string {
  return `${key.slice(0, 14)}…${key.slice(-4)}`;
}

// Shared with the worker, which signs outbound webhooks with a stored secret.
export { decryptSecret, encryptSecret };
