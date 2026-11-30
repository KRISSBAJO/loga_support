import nodemailer, { type Transporter } from "nodemailer";
import type { SendingIdentity } from "@logaxp/db";

// Email goes out through this interface, so the provider can change without
// touching delivery logic.

export interface OutboundEmail {
  to: string;
  fromName: string;
  subject: string;
  text: string;
  /** The same message laid out, for clients that show HTML. The text stays the whole message for those that do not. */
  html?: string;
  /** Where a reply goes: the ticket's own reply address. */
  replyTo?: string;
  /** Our Message-ID, so a bounce report can be matched to its notification. */
  messageId?: string;
  /** The workspace this is sent for, when it should come from that workspace's own address if it has one. */
  workspaceId?: string;
  /** The workspace's own address and signing key. Filled in on the way out (sendAsCompany.ts). */
  sender?: SendingIdentity;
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
        `From:    ${email.fromName}${email.sender ? ` <${email.sender.address}> (signed: ${email.sender.selector}._domainkey.${email.sender.domain})` : ""}`,
        ...(email.replyTo ? [`Reply-To: ${email.replyTo}`] : []),
        ...(email.messageId ? [`Message-ID: ${email.messageId}`] : []),
        `Subject: ${email.subject}`,
        ...(email.html ? ["(with an HTML version)"] : []),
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
  return mailerTransport(mailer, from, `SMTP ${env.SMTP_HOST}:${port} as ${from}`);
}

/** A mailer that writes each message out in full without sending it anywhere, so a test can read what would go. */
export const composingMailer = (): Transporter => nodemailer.createTransport({ streamTransport: true, buffer: true });

/** Sends through a mailer. `sent` is handed each message as it went, when the mailer keeps it. */
export function mailerTransport(mailer: Transporter, from: string, description: string, sent?: (raw: string) => void): EmailTransport {
  return {
    description,
    async send(email) {
      const info: { message?: unknown } = await mailer.sendMail({
        // From the company's own address when it has proven one, signed with its key so the
        // receiving server can tell it is theirs. The envelope stays ours, so a bounce still
        // comes back here and is matched to its notification.
        from: { name: email.fromName, address: email.sender?.address ?? from },
        ...(email.sender
          ? {
              envelope: { from, to: email.to },
              dkim: { domainName: email.sender.domain, keySelector: email.sender.selector, privateKey: email.sender.privateKey },
            }
          : {}),
        to: email.to,
        subject: email.subject,
        text: email.text,
        ...(email.html ? { html: email.html } : {}),
        ...(email.replyTo ? { replyTo: email.replyTo } : {}),
        ...(email.messageId ? { messageId: email.messageId } : {}),
      });
      if (sent && Buffer.isBuffer(info.message)) sent(info.message.toString("utf8"));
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
  if (provider === "resend") {
    // Resend uses the same sending key for its API and its SMTP service.
    const key = env.RESEND_API_KEY || (env.SMTP_HOST === "smtp.resend.com" && env.SMTP_PASSWORD);
    const from = env.MAIL_FROM;
    if (!key || !from) throw new Error("Resend requires a sending key and MAIL_FROM.");
    return {
      description: `Resend HTTPS as ${from}`,
      async send(email) {
        if (email.sender) {
          // Workspace-owned DKIM keys are applied locally by the SMTP transport.
          return smtpTransport(env).send(email);
        }
        const name = email.fromName.replace(/["\\\r\n]/g, " ");
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(15000),
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            from: `"${name}" <${from}>`,
            to: [email.to],
            subject: email.subject,
            text: email.text,
            html: email.html,
            reply_to: email.replyTo,
            headers: email.messageId ? { "Message-ID": email.messageId } : undefined,
          }),
        });
        if (!response.ok) throw new Error(`Resend email request failed (HTTP ${response.status}).`);
      },
    };
  }
  if (provider === "console") return consoleTransport;
  if (env.SMTP_HOST?.trim()) return smtpTransport(env);

  console.warn(
    provider === "smtp"
      ? "EMAIL_PROVIDER is smtp but SMTP_HOST is empty. Emails are being PRINTED, NOT SENT, until SMTP_HOST is set."
      : `EMAIL_PROVIDER is "${provider}", which has no direct integration yet, and SMTP_HOST is empty. Emails are being PRINTED, NOT SENT. Set SMTP_HOST (and SMTP_USER, SMTP_PASSWORD) to send through an SMTP server.`,
  );
  return consoleTransport;
}
