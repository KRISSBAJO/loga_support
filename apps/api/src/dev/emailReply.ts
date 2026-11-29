import { createPool, loadRootEnv, replyAddress, requireEnv } from "@logaxp/db";

// Development tool. Plays the part of the email provider: delivers a customer's
// emailed reply to the inbound webhook, the way a real provider would after
// receiving it at the ticket's reply address.
//
//   pnpm email:reply -- --ref OMO-AB123 --text "Thanks, that worked."
//   pnpm email:reply -- --ref OMO-AB123 --from someone.else@example.com --text "Let me in"

function option(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? (process.argv[index + 1] ?? fallback) : fallback;
}

loadRootEnv();
const reference = option("ref", "");
if (!reference) throw new Error("Pass the ticket reference: --ref OMO-AB123");

const pool = createPool(requireEnv("DATABASE_OWNER_URL"));
try {
  const { rows } = await pool.query<{ slug: string; reply_token: string; email: string | null; subject: string }>(
    `SELECT w.slug, t.reply_token, c.email, t.subject
       FROM tickets t
       JOIN workspaces w ON w.id = t.workspace_id
       JOIN contacts c ON c.id = t.contact_id
      WHERE t.reference = $1`,
    [reference],
  );
  const ticket = rows[0];
  if (!ticket) throw new Error(`No ticket with reference ${reference}`);

  const domain = process.env.INBOUND_EMAIL_DOMAIN ?? "reply.localhost";
  const text = option("text", "Thanks for the reply.");
  const response = await fetch(`http://127.0.0.1:${process.env.API_PORT ?? 4300}/v1/inbound/email`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${requireEnv("INBOUND_EMAIL_SECRET")}` },
    body: JSON.stringify({
      message_id: `<${crypto.randomUUID()}@mail.example.com>`,
      from: option("from", ticket.email ?? "unknown@example.com"),
      to: [replyAddress(ticket.slug, ticket.reply_token, domain)],
      subject: `Re: ${ticket.subject}`,
      // What a mail client sends: the new text, then the quoted original.
      text: `${text}\n\nOn Sat, 28 Nov 2026 at 16:00, Support <support@example.com> wrote:\n> -- Reply above this line --\n> (the original message)\n`,
      verdicts: { dmarc: "pass" },
    }),
  });
  console.log(response.status, await response.text());
} finally {
  await pool.end();
}
