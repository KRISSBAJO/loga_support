import nodemailer from "nodemailer";

// Email goes out through this interface, so the provider can change without
// touching delivery logic.

export interface OutboundEmail {
  to: string;
  fromName: string;
  subject: string;
  text: string;
  /** Where a reply goes: the ticket's own reply address. */
  replyTo?: string;
  /** Our Message-ID, so a bounce report can be matched to its notification. */
  messageId?: string;
}

export interface EmailTransport {
  /** What is actually sending, for the startup log. */
  readonly description?: string;
  send(email: OutboundEmail): Promise<void>;
}

/** Development transport: prints the email instead of sending it. */
export const consoleTransport: EmailTransport = {
  description: "console (emails are printed here, not sent)",
  async send(email) {
    console.log(
      [
        "──────── email (console transport, not sent) ────────",
        `To:      ${email.to}`,
        `From:    ${email.fromName}`,
        ...(email.replyTo ? [`Reply-To: ${email.replyTo}`] : []),
        ...(email.messageId ? [`Message-ID: ${email.messageId}`] : []),
        `Subject: ${email.subject}`,
        "",
        email.text,
        "──────────────────────────────────────────────────────",
      ].join("\n"),
    );
  },
};

/** Sends through any SMTP server. */
function smtpTransport(env: NodeJS.ProcessEnv): EmailTransport {
  const from = env.MAIL_FROM;
  if (!from) throw new Error("MAIL_FROM must be set to send email over SMTP.");
  const port = Number(env.SMTP_PORT ?? 587);
  const mailer = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    // "true" means TLS from the first byte (usually port 465). Otherwise the
    // connection upgrades with STARTTLS, which is required, not optional.
    secure: env.SMTP_SECURE === "true",
    requireTLS: env.SMTP_SECURE !== "true",
    ...(env.SMTP_USER ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD ?? "" } } : {}),
  });
  return {
    description: `SMTP ${env.SMTP_HOST}:${port} as ${from}`,
    async send(email) {
      await mailer.sendMail({
        from: { name: email.fromName, address: from },
        to: email.to,
        subject: email.subject,
        text: email.text,
        ...(email.replyTo ? { replyTo: email.replyTo } : {}),
        ...(email.messageId ? { messageId: email.messageId } : {}),
      });
    },
  };
}

/**
 * Chooses how email is sent from the environment.
 *   EMAIL_PROVIDER=console          print, do not send (the default)
 *   EMAIL_PROVIDER=smtp + SMTP_HOST send over SMTP
 * Any other provider name sends over SMTP if SMTP_HOST is set. If it is not,
 * nothing can be sent, so emails are printed and a warning says why.
 */
export function createTransport(env: NodeJS.ProcessEnv): EmailTransport {
  const provider = (env.EMAIL_PROVIDER ?? env.EMAIL_TRANSPORT ?? "console").trim().toLowerCase();
  if (provider === "console") return consoleTransport;
  if (env.SMTP_HOST?.trim()) return smtpTransport(env);

  console.warn(
    provider === "smtp"
      ? "EMAIL_PROVIDER is smtp but SMTP_HOST is empty. Emails are being PRINTED, NOT SENT, until SMTP_HOST is set."
      : `EMAIL_PROVIDER is "${provider}", which has no direct integration yet, and SMTP_HOST is empty. Emails are being PRINTED, NOT SENT. Set SMTP_HOST (and SMTP_USER, SMTP_PASSWORD) to send through an SMTP server.`,
  );
  return consoleTransport;
}
