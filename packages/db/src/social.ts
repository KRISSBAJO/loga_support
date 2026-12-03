import { createHmac, timingSafeEqual } from "node:crypto";

// Messenger, Instagram (Meta's Graph API, through a Facebook Page) and
// Telegram (its Bot API). Shared by the API, which receives messages and
// connects the accounts, and the worker, which sends the desk's replies.

export const TELEGRAM_API_BASE = "https://api.telegram.org";

/** The chat channels besides WhatsApp. SMS knows a customer by phone number, the others by an ID of their own. */
export type SocialChannel = "messenger" | "instagram" | "telegram" | "sms";
export const SOCIAL_CHANNELS: SocialChannel[] = ["messenger", "instagram", "telegram", "sms"];

export const TWILIO_API_BASE = "https://api.twilio.com";

/** Messenger and Instagram let a business answer freely for this long after the customer last wrote. */
export const META_WINDOW_MS = 24 * 60 * 60 * 1000;
/** With the human agent tag, a person on the team may still answer for this long. */
export const META_HUMAN_AGENT_MS = 7 * 24 * 60 * 60 * 1000;

export interface TelegramAnswer {
  ok: boolean;
  status: number;
  result: Record<string, unknown> | null;
  description: string | null;
  retryAfter: number | null;
}

/** Calls the Telegram Bot API. A network failure throws; an answer, good or bad, is returned. */
export async function callTelegram(fetchImpl: typeof fetch, apiBase: string, token: string, method: string, body: Record<string, unknown> = {}): Promise<TelegramAnswer> {
  const response = await fetchImpl(`${apiBase.replace(/\/+$/, "")}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const answer = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: unknown; description?: unknown; parameters?: { retry_after?: unknown } };
  return {
    ok: response.ok && answer.ok === true,
    status: response.status,
    result: answer.result && typeof answer.result === "object" ? (answer.result as Record<string, unknown>) : null,
    description: typeof answer.description === "string" ? answer.description : null,
    retryAfter: typeof answer.parameters?.retry_after === "number" ? answer.parameters.retry_after : null,
  };
}

/** What Telegram said, in words an administrator can act on. */
export function telegramErrorInWords(answer: TelegramAnswer): string {
  if (answer.status === 401 || answer.status === 404) return "Telegram refused the bot token. Copy it again from @BotFather.";
  if (answer.status === 403) return "The customer has blocked the bot or deleted the chat, so Telegram won't deliver it.";
  if (answer.status === 429) return "Telegram is limiting how fast the bot sends. It will be tried again.";
  return (answer.description ? `Telegram: ${answer.description}` : "Telegram refused the message.").slice(0, 300);
}

/** Meta's Messenger and Instagram errors, in words. */
export function metaMessagingErrorInWords(code: number | null, subcode: number | null, detail: string | null): string {
  if (code === 190) return "Meta refused the page access token. It may have expired: make a long-lived page token again.";
  if (code === 10 && subcode === 2018278) return "More than 24 hours have passed since the customer last wrote, so Meta won't take a reply without the human agent permission.";
  if (code === 10 || code === 200) return "The page access token is not allowed to send messages. Give the app the pages_messaging (and instagram_manage_messages) permission.";
  if (code === 551) return "This person isn't available on Messenger right now.";
  if (code === 100 && subcode === 2018001) return "The customer can no longer be reached on this channel.";
  if (code === 4 || code === 613 || code === 32) return "Meta is limiting how fast the page sends. It will be tried again.";
  return (detail ? `Meta: ${detail}` : "Meta refused the message.").slice(0, 300);
}

export interface TwilioAnswer {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
}

/** Calls Twilio's REST API with the account's SID and auth token. Form-encoded, as Twilio takes it. */
export async function callTwilio(fetchImpl: typeof fetch, apiBase: string, accountSid: string, authToken: string, path: string, form?: Record<string, string>): Promise<TwilioAnswer> {
  const response = await fetchImpl(`${apiBase.replace(/\/+$/, "")}/2010-04-01/Accounts/${encodeURIComponent(accountSid)}${path}`, {
    method: form ? "POST" : "GET",
    headers: {
      authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
      ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(form ? { body: new URLSearchParams(form).toString() } : {}),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, body };
}

/** What Twilio said, in words an administrator can act on. */
export function twilioErrorInWords(answer: TwilioAnswer): string {
  const code = typeof answer.body.code === "number" ? answer.body.code : null;
  if (answer.status === 401 || code === 20003) return "Twilio refused the account SID or auth token.";
  if (code === 21610) return "The customer has replied STOP to this number, so Twilio won't send to them.";
  if (code === 21211 || code === 21614) return "That isn't a number Twilio can text.";
  if (code === 21408 || code === 21612) return "Twilio isn't allowed to send texts to this country from this number. Check the geographic permissions in Twilio.";
  if (code === 20429 || answer.status === 429) return "Twilio is limiting how fast this number sends. It will be tried again.";
  return (typeof answer.body.message === "string" ? `Twilio: ${answer.body.message}` : "Twilio refused the message.").slice(0, 300);
}

/**
 * Checks Twilio's X-Twilio-Signature: base64 HMAC-SHA1, with the auth token,
 * of the full address Twilio called followed by each posted field's name and
 * value, sorted by name.
 */
export function verifyTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string | undefined): boolean {
  if (!signature) return false;
  const wanted = Buffer.from(signTwilioRequest(authToken, url, params));
  const given = Buffer.from(signature);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export function signTwilioRequest(authToken: string, url: string, params: Record<string, string>): string {
  const data = url + Object.keys(params).sort().map((key) => key + params[key]).join("");
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}
