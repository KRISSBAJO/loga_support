import { hashToken, randomToken, type Pool, type SendSignupEmailPayload } from "@logaxp/db";
import { BRAND_NAME } from "./brand.ts";
import type { EmailTransport } from "./email.ts";

/**
 * Emails the link that verifies a new registration. The token is created here,
 * so it never sits in the job queue; sending again replaces the earlier link.
 */
export async function sendSignupEmail(
  pool: Pool,
  transport: EmailTransport,
  webOrigin: string,
  payload: SendSignupEmailPayload,
): Promise<void> {
  const token = randomToken();
  const updated = await pool.query<{ email: string; first_name: string; company_name: string }>(
    `UPDATE signups
        SET token_hash = $2
      WHERE id = $1 AND completed_at IS NULL AND expires_at > now()
      RETURNING email, first_name, company_name`,
    [payload.signupId, hashToken(token)],
  );
  const signup = updated.rows[0];
  // Finished or expired since the job was queued.
  if (!signup) return;

  await transport.send({
    to: signup.email,
    fromName: BRAND_NAME,
    subject: "Confirm your email to finish setting up your workspace",
    text: [
      `Hi ${signup.first_name},`,
      "",
      `Confirm your email address to finish setting up ${signup.company_name}'s workspace:`,
      // The token rides in the fragment, which browsers never send to a server or log.
      `${webOrigin}/signup/verify#token=${token}`,
      "",
      "The link works for 24 hours. If you did not ask for this, you can ignore this email.",
    ].join("\n"),
  });
}
