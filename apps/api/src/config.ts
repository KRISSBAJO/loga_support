import { loadBillingConfig, textFromEnv, vapidFromEnv, WHATSAPP_API_BASE, TELEGRAM_API_BASE, TWILIO_API_BASE, type BillingConfig, type TextConfig, type VapidKeys } from "@logaxp/db";
import { loadRootEnv, requireEnv } from "@logaxp/db";
import { readAiSettings, type AiSettings } from "./ai/client.ts";

export interface Config {
  databaseAppUrl: string;
  port: number;
  webOrigin: string;
  secretsKey: string;
  /** Trial length, seat prices and the payment providers' keys. */
  billing: BillingConfig;
  /** Development only: lets a webhook go to http and to private addresses such as localhost. */
  webhooksAllowPrivateTargets: boolean;
  /** Portals live at <workspace slug>.<portalBaseDomain>. */
  portalBaseDomain: string;
  /** Employee portals live at <workspace slug>.<this>. */
  employeePortalBaseDomain: string;
  /** http in development, https everywhere else. */
  portalScheme: string;
  /** Published terms and privacy notice. Registration asks for agreement only when these are set. */
  termsUrl: string | null;
  privacyUrl: string | null;
  /** Where attachment downloads are served: its own origin, with no session. */
  attachmentsBaseUrl: string;
  /** Reply addresses are <workspace>+<token>@inboundEmailDomain. */
  inboundEmailDomain: string;
  /** The email provider's webhook authenticates with this. */
  inboundEmailSecret: string;
  /** Model providers for AI assistance. A provider is used when its key is set. */
  ai: AiSettings;
  /** Unlocks the operations console. Unset, or shorter than 32 characters, and the console is off. */
  operatorAccessKey: string | null;
  production: boolean;
  /** The marketing site's addresses. They alone may ask whether this browser is signed in. */
  landingOrigins: string[];
  /** A registration sent sooner than this after the form was opened is a script's, not a person's. */
  signupMinSeconds: number;
  /** Where the API is reached from outside: what a connected app, or Slack, is told to call. */
  publicApiUrl: string;
  /** The keys browser push is signed with. Null when it is not set up: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY. */
  push: VapidKeys | null;
  /** SMS (Twilio, Termii) and WhatsApp (Meta), whichever are set up. */
  text: TextConfig;
  /** Optional. Expo asks for it only when "enhanced security" is on for the project. */
  expoAccessToken: string | null;
  /** Slack's API. Changed only to point at a stand-in. */
  slackApiUrl: string;
  /** Meta's Graph API, for WhatsApp with customers. Tests point it elsewhere. */
  whatsappApiUrl: string;
  /** Telegram's Bot API. Tests point it elsewhere. */
  telegramApiUrl: string;
  /** Twilio's REST API, for SMS with customers. Tests point it elsewhere. */
  twilioApiUrl: string;
  /** Requests per minute per client address. Tests raise these. */
  rateLimits: { global: number; signIn: number; createTicket: number; portalSignIn: number; upload: number; signup: number; ai: number; appEvents?: number };
}

export function loadConfig(): Config {
  loadRootEnv();
  return {
    databaseAppUrl: requireEnv("DATABASE_APP_URL"),
    port: Number(process.env.API_PORT ?? process.env.PORT ?? 4300),
    webOrigin: process.env.WEB_ORIGIN ?? "http://localhost:4301",
    secretsKey: requireEnv("SECRETS_KEY"),
    billing: loadBillingConfig(process.env),
    webhooksAllowPrivateTargets: process.env.WEBHOOKS_ALLOW_PRIVATE_TARGETS === "true",
    portalBaseDomain: process.env.PORTAL_BASE_DOMAIN ?? "help.localhost:4301",
    employeePortalBaseDomain: process.env.EMPLOYEE_PORTAL_BASE_DOMAIN ?? "team.localhost:4301",
    portalScheme: process.env.PORTAL_SCHEME ?? "https",
    termsUrl: process.env.TERMS_URL || null,
    privacyUrl: process.env.PRIVACY_URL || null,
    attachmentsBaseUrl: process.env.ATTACHMENTS_BASE_URL ?? "http://files.localhost:4300",
    inboundEmailDomain: process.env.INBOUND_EMAIL_DOMAIN ?? "reply.localhost",
    inboundEmailSecret: requireEnv("INBOUND_EMAIL_SECRET"),
    ai: readAiSettings(process.env),
    operatorAccessKey: (process.env.OPERATOR_ACCESS_KEY ?? "").length >= 32 ? process.env.OPERATOR_ACCESS_KEY! : null,
    production: process.env.NODE_ENV === "production",
    landingOrigins: (process.env.LANDING_ORIGINS ?? "http://localhost:4310,http://localhost:4311").split(",").map((origin) => origin.trim().replace(/\/+$/, "")).filter(Boolean),
    signupMinSeconds: Number(process.env.SIGNUP_MIN_SECONDS ?? 3),
    publicApiUrl: (process.env.PUBLIC_API_URL ?? process.env.WEB_ORIGIN ?? "http://localhost:4301").replace(/\/+$/, ""),
    push: vapidFromEnv(process.env),
    text: textFromEnv(process.env),
    expoAccessToken: process.env.EXPO_ACCESS_TOKEN || null,
    slackApiUrl: process.env.SLACK_API_URL ?? "https://slack.com/api",
    whatsappApiUrl: process.env.WHATSAPP_API_URL ?? WHATSAPP_API_BASE,
    telegramApiUrl: process.env.TELEGRAM_API_URL ?? TELEGRAM_API_BASE,
    twilioApiUrl: process.env.TWILIO_API_URL ?? TWILIO_API_BASE,
    rateLimits: { global: 600, signIn: 10, createTicket: 120, portalSignIn: 20, upload: 30, signup: 10, ai: 30, appEvents: 300 },
  };
}
