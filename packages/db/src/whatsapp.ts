import { createHmac, timingSafeEqual } from "node:crypto";

// WhatsApp with customers, through Meta's Cloud API. Shared by the API (which
// receives messages and connects a number) and the worker (which sends the
// desk's replies).

export const WHATSAPP_API_BASE = "https://graph.facebook.com/v21.0";

/** WhatsApp lets a business write freely for this long after the customer last wrote. */
export const WHATSAPP_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface WhatsAppAnswer {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

/** Calls the Cloud API. A network failure throws; an answer, good or bad, is returned. */
export async function callWhatsApp(
  fetchImpl: typeof fetch,
  apiBase: string,
  accessToken: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<WhatsAppAnswer> {
  const response = await fetchImpl(`${apiBase.replace(/\/+$/, "")}/${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${accessToken}`, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, body: answer };
}

export interface WhatsAppError {
  code: number | null;
  message: string;
}

export function whatsappError(answer: WhatsAppAnswer | { error?: unknown }): WhatsAppError {
  const error = ("body" in answer ? answer.body.error : answer.error) as { code?: unknown; message?: unknown; error_data?: { details?: unknown } } | undefined;
  const code = typeof error?.code === "number" ? error.code : null;
  const detail = typeof error?.error_data?.details === "string" ? error.error_data.details : typeof error?.message === "string" ? error.message : null;
  return { code, message: whatsappErrorInWords(code, detail) };
}

/** What went wrong, in words an administrator can act on. */
export function whatsappErrorInWords(code: number | null, detail: string | null): string {
  switch (code) {
    case 190:
      return "WhatsApp refused the access token. It may have expired: make a permanent one (a system user token) in Meta Business settings.";
    case 10:
    case 200:
      return "The access token is not allowed to send for this number. Give it the whatsapp_business_messaging permission.";
    case 100:
      return `WhatsApp did not accept the request${detail ? `: ${detail}` : ""}. Check the phone number ID.`;
    case 131047:
      return "More than 24 hours have passed since the customer last wrote, so WhatsApp only accepts an approved template.";
    case 131026:
      return "This number cannot receive WhatsApp messages.";
    case 132001:
      return "WhatsApp has no approved template with that name and language.";
    case 131051:
      return "WhatsApp does not support this kind of message.";
    case 131056:
    case 130429:
    case 80007:
      return "WhatsApp is limiting how fast this number sends. It will be tried again.";
    default:
      return (detail ? `WhatsApp: ${detail}` : "WhatsApp refused the message.").slice(0, 300);
  }
}

/** Whether trying the same thing again later could work. */
export function whatsappRetryable(answer: WhatsAppAnswer, error: WhatsAppError): boolean {
  return answer.status >= 500 || answer.status === 429 || error.code === 131056 || error.code === 130429 || error.code === 80007 || error.code === 2;
}

/** Checks Meta's X-Hub-Signature-256 header against the app secret. */
export function verifyMetaSignature(appSecret: string, signature: string | undefined, rawBody: string): boolean {
  if (!signature?.startsWith("sha256=")) return false;
  const wanted = Buffer.from(`sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`);
  const given = Buffer.from(signature);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export function signMetaRequest(appSecret: string, rawBody: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;
}

/**
 * A template's variable may not hold new lines, tabs or more than four spaces
 * in a row, and is at most 1024 characters.
 */
export function templateText(text: string): string {
  const flat = text.replace(/\s*\n\s*/g, " · ").replace(/[\t ]{2,}/g, " ").trim();
  return flat.length > 1000 ? `${flat.slice(0, 997)}...` : flat;
}

/** A WhatsApp number as people write it: WhatsApp gives digits, country code first. */
export function formatPhone(digits: string): string {
  return `+${digits}`;
}
