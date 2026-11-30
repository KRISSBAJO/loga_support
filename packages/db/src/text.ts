// Three more ways to reach a person: a text message by SMS (Twilio, or Termii
// for Nigerian numbers), a WhatsApp message (Meta's Cloud API), and a post to
// a Microsoft Teams channel.
//
// Like push, none of these carries what a customer wrote. They cost money
// and wake people, so they are kept for what a person has asked to be texted
// about: by default, only an escalation.

export interface TextConfig {
  twilio: { accountSid: string; authToken: string; from: string | null; messagingServiceSid: string | null; apiBase: string } | null;
  termii: { apiKey: string; senderId: string; baseUrl: string; channel: string } | null;
  whatsapp: { accessToken: string; phoneNumberId: string; template: string; language: string; apiBase: string } | null;
}

export type TextOutcome = { ok: true; provider: string } | { ok: false; provider: string; error: string };

const clean = (value: string | undefined) => value?.trim() || null;

/** What is set up on this server. Anything missing is simply not offered. */
export function textFromEnv(env: NodeJS.ProcessEnv): TextConfig {
  const sid = clean(env.TWILIO_ACCOUNT_SID);
  const token = clean(env.TWILIO_AUTH_TOKEN);
  const from = clean(env.TWILIO_FROM_NUMBER);
  const service = clean(env.TWILIO_MESSAGING_SERVICE_SID);
  const termiiKey = clean(env.TERMII_API_KEY);
  const termiiSender = clean(env.TERMII_SENDER_ID);
  const waToken = clean(env.WHATSAPP_ACCESS_TOKEN);
  const waNumber = clean(env.WHATSAPP_PHONE_NUMBER_ID);
  const waTemplate = clean(env.WHATSAPP_TEMPLATE_NAME);
  return {
    twilio: sid && token && (from || service) ? { accountSid: sid, authToken: token, from, messagingServiceSid: service, apiBase: clean(env.TWILIO_API_URL) ?? "https://api.twilio.com" } : null,
    termii: termiiKey && termiiSender ? { apiKey: termiiKey, senderId: termiiSender, baseUrl: (clean(env.TERMII_BASE_URL) ?? "https://v3.api.termii.com").replace(/\/+$/, ""), channel: clean(env.TERMII_CHANNEL) ?? "dnd" } : null,
    whatsapp: waToken && waNumber && waTemplate ? { accessToken: waToken, phoneNumberId: waNumber, template: waTemplate, language: clean(env.WHATSAPP_TEMPLATE_LANGUAGE) ?? "en", apiBase: clean(env.WHATSAPP_API_URL) ?? "https://graph.facebook.com/v21.0" } : null,
  };
}

export const NO_TEXT: TextConfig = { twilio: null, termii: null, whatsapp: null };

/** A number in international form, or null when it is not one: "+234 801 234 5678" becomes "+2348012345678". */
export function normalizePhone(raw: string): string | null {
  const tidy = raw.replace(/[\s().-]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(tidy) ? tidy : null;
}

/** Which service carries an SMS to this number. Nigerian numbers go by Termii when it is set up; the rest by Twilio. Either stands in for the other. */
export function smsProviderFor(config: TextConfig, phone: string): "termii" | "twilio" | null {
  if (phone.startsWith("+234") && config.termii) return "termii";
  if (config.twilio) return "twilio";
  return config.termii ? "termii" : null;
}

const short = (text: string) => text.slice(0, 250);

export async function sendSms(fetchImpl: typeof fetch, config: TextConfig, phone: string, body: string): Promise<TextOutcome> {
  const provider = smsProviderFor(config, phone);
  if (!provider) return { ok: false, provider: "none", error: "Text messages are not set up on this server." };
  try {
    if (provider === "twilio") {
      const twilio = config.twilio!;
      const form = new URLSearchParams({ To: phone, Body: body });
      if (twilio.messagingServiceSid) form.set("MessagingServiceSid", twilio.messagingServiceSid);
      else form.set("From", twilio.from!);
      const response = await fetchImpl(`${twilio.apiBase}/2010-04-01/Accounts/${encodeURIComponent(twilio.accountSid)}/Messages.json`, {
        method: "POST",
        headers: { authorization: `Basic ${Buffer.from(`${twilio.accountSid}:${twilio.authToken}`).toString("base64")}`, "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.ok) return { ok: true, provider };
      const answer = (await response.json().catch(() => null)) as { message?: string; code?: number } | null;
      return { ok: false, provider, error: short(`Twilio refused it: ${answer?.message ?? `it answered ${response.status}`}${answer?.code ? ` (${answer.code})` : ""}`) };
    }
    const termii = config.termii!;
    const response = await fetchImpl(`${termii.baseUrl}/api/sms/send`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Termii takes the number without its plus sign.
      body: JSON.stringify({ api_key: termii.apiKey, to: phone.slice(1), from: termii.senderId, sms: body, type: "plain", channel: termii.channel }),
      signal: AbortSignal.timeout(10_000),
    });
    const answer = (await response.json().catch(() => null)) as { message_id?: string; message?: string; code?: string } | null;
    if (response.ok && (answer?.message_id || answer?.code === "ok")) return { ok: true, provider };
    return { ok: false, provider, error: short(`Termii refused it: ${answer?.message ?? `it answered ${response.status}`}`) };
  } catch (error) {
    return { ok: false, provider, error: short(`The text service could not be reached: ${(error as Error).message}`) };
  }
}

/**
 * A WhatsApp message. A business may only start a conversation with a
 * template Meta has approved, so this sends one: its body has two blanks,
 * {{1}} for what happened and {{2}} for the link.
 */
export async function sendWhatsApp(fetchImpl: typeof fetch, config: TextConfig, phone: string, title: string, url: string): Promise<TextOutcome> {
  const whatsapp = config.whatsapp;
  if (!whatsapp) return { ok: false, provider: "none", error: "WhatsApp is not set up on this server." };
  try {
    const response = await fetchImpl(`${whatsapp.apiBase}/${encodeURIComponent(whatsapp.phoneNumberId)}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${whatsapp.accessToken}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: phone.slice(1),
        type: "template",
        template: { name: whatsapp.template, language: { code: whatsapp.language }, components: [{ type: "body", parameters: [{ type: "text", text: title }, { type: "text", text: url }] }] },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const answer = (await response.json().catch(() => null)) as { messages?: { id: string }[]; error?: { message?: string; code?: number } } | null;
    if (response.ok && answer?.messages?.length) return { ok: true, provider: "meta" };
    return { ok: false, provider: "meta", error: short(`WhatsApp refused it: ${answer?.error?.message ?? `it answered ${response.status}`}`) };
  } catch (error) {
    return { ok: false, provider: "meta", error: short(`WhatsApp could not be reached: ${(error as Error).message}`) };
  }
}

// ---- Microsoft Teams ------------------------------------------------------------------------

// Where Teams' incoming webhooks and workflows live. Anything else is refused,
// so nobody can make this server post to an address of their choosing.
const TEAMS_HOSTS = [/(^|\.)webhook\.office\.com$/, /(^|\.)logic\.azure\.com$/, /(^|\.)api\.powerplatform\.com$/];

export function isTeamsWebhook(address: string): boolean {
  try {
    const url = new URL(address);
    return url.protocol === "https:" && !url.username && TEAMS_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

export async function sendTeams(fetchImpl: typeof fetch, webhook: string, title: string, url: string, detail: string | null = null): Promise<TextOutcome> {
  if (!isTeamsWebhook(webhook)) return { ok: false, provider: "teams", error: "That is not a Microsoft Teams webhook address." };
  try {
    const response = await fetchImpl(webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "message",
        attachments: [
          {
            contentType: "application/vnd.microsoft.card.adaptive",
            content: {
              $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
              type: "AdaptiveCard",
              version: "1.4",
              body: [
                { type: "TextBlock", text: title, weight: "Bolder", wrap: true },
                ...(detail ? [{ type: "TextBlock", text: detail, wrap: true, isSubtle: true }] : []),
              ],
              actions: [{ type: "Action.OpenUrl", title: "Open", url }],
            },
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (response.ok) return { ok: true, provider: "teams" };
    return { ok: false, provider: "teams", error: `Teams answered ${response.status}. The webhook may have been removed.` };
  } catch (error) {
    return { ok: false, provider: "teams", error: short(`Teams could not be reached: ${(error as Error).message}`) };
  }
}
