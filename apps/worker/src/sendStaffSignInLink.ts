import { hashToken, randomToken, type Pool, type SendStaffSignInLinkPayload } from "@logaxp/db";
import { BRAND_NAME } from "./brand.ts";
import type { EmailTransport } from "./email.ts";
import { actionEmail } from "./emailLayout.ts";

const SIGN_IN_LINK_MINUTES = 15;

/**
 * Emails a staff member a one-time link that signs them in. Nothing is sent,
 * and nothing is revealed, if the address has no account. The token is made
 * here so it never sits in the job queue.
 */
export async function sendStaffSignInLink(
  pool: Pool,
  transport: EmailTransport,
  webOrigin: string,
  payload: SendStaffSignInLinkPayload,
): Promise<void> {
  const account = await pool.query<{ staff_user_id: string }>("SELECT staff_user_id FROM staff_account_by_email($1)", [
    payload.email,
  ]);
  const staffUserId = account.rows[0]?.staff_user_id;
  if (!staffUserId) return;

  const token = randomToken();
  await pool.query(
    `INSERT INTO staff_login_tokens (staff_user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + make_interval(mins => $3))`,
    [staffUserId, hashToken(token), SIGN_IN_LINK_MINUTES],
  );

  await transport.send({
    to: payload.email,
    fromName: BRAND_NAME,
    subject: `Your ${BRAND_NAME} sign-in link`,
    ...actionEmail({
      brand: { name: BRAND_NAME },
      preview: `Sign in to ${BRAND_NAME}. The link works for ${SIGN_IN_LINK_MINUTES} minutes.`,
      heading: "Sign in",
      body: [`Here is the sign-in link you asked for. It takes you straight to your desk on ${BRAND_NAME}.`],
      // The token rides in the fragment, which browsers never send to a server or log.
      action: { label: "Sign in", url: `${webOrigin}/sign-in#token=${token}` },
      note: `It works once and expires in ${SIGN_IN_LINK_MINUTES} minutes. If you didn't ask for it, you can ignore this email: nobody can sign in without it.`,
    }),
  });
}
