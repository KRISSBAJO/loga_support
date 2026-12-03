// Messenger, Instagram (Meta's Graph API, through a Facebook Page) and
// Telegram (its Bot API). Shared by the API, which receives messages and
// connects the accounts, and the worker, which sends the desk's replies.

export const TELEGRAM_API_BASE = "https://api.telegram.org";

export type SocialChannel = "messenger" | "instagram" | "telegram";
export const SOCIAL_CHANNELS: SocialChannel[] = ["messenger", "instagram", "telegram"];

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
