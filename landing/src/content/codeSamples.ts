/**
 * Integration samples shown in the "For developers" section.
 *
 * They follow build spec section 4: JWT signed with HS256 and a per-environment secret,
 * `sub` is the stable external user ID, `exp` at most five minutes ahead, a single-use `jti`,
 * and a `context` claim limited to the fields the application declared.
 * Endpoint paths, hostnames and the application/environment claim names are illustrative.
 */

export interface CodeSample {
  id: string;
  tab: string;
  filename: string;
  title: string;
  summary: string;
  points: readonly string[];
  code: string;
}

const serverApi = `// Runs on your backend. Endpoint and field names are illustrative.
const response = await fetch("https://api.logasupport.example/v1/tickets", {
  method: "POST",
  headers: {
    // API keys are scoped to one environment and stored hashed on our side.
    Authorization: \`Bearer \${process.env.SUPPORT_API_KEY}\`,
    // A retry with the same key returns the same ticket, never a duplicate.
    "Idempotency-Key": \`help-\${booking.id}-\${attemptId}\`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    customer: {
      external_id: user.id, // your stable user ID, not the email
      email: user.email,
      name: user.displayName,
    },
    subject: "Paid, but my tickets never arrived",
    message: form.description, // stored as a customer statement
    context: {
      // Verified because your server sent it. Undeclared fields are rejected.
      booking_reference: booking.reference,
      event_name: booking.eventName,
      payment_status: booking.paymentStatus,
      app_version: "4.12.0",
    },
  }),
});

const ticket = await response.json();
// => { reference: "OMO-4F7K2", ... }`;

const identityToken = `// Runs on your backend. The signing secret never reaches the browser.
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";

export function signSupportToken(user, booking) {
  return jwt.sign(
    {
      app_id: "app_omoshow_web", // illustrative claim names for
      env: "production",         // the application and environment
      sub: user.id,              // stable external user ID
      email: user.email,
      name: user.displayName,
      jti: randomUUID(),         // accepted once
      context: {
        // Only fields this application has declared.
        booking_reference: booking.reference,
        event_name: booking.eventName,
        payment_status: booking.paymentStatus,
        app_version: "4.12.0",
      },
    },
    process.env.SUPPORT_SIGNING_SECRET, // one secret per environment
    {
      algorithm: "HS256",
      expiresIn: "5m", // the maximum; shorter is fine
      keyid: process.env.SUPPORT_SIGNING_KEY_ID, // lets you rotate with overlap
    },
  );
}`;

const portalLink = `// Runs in your web app when the customer taps "Get help with this booking".
async function openHelp(bookingId) {
  // 1. Ask your own backend for a token (see "Sign an identity token").
  const response = await fetch("/api/support-token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bookingId }),
  });
  const { token } = await response.json();

  // 2. Send the customer to your hosted help center.
  //    The token rides in the URL fragment, which browsers do not send to servers,
  //    and the help center removes it immediately after exchanging it for a session.
  const portal = "https://omoshow.logasupport.example";
  window.location.assign(\`\${portal}/requests/new#token=\${token}\`);
}

// A customer who arrives without a token signs in with a verified email link.`;

export const codeSamples: readonly CodeSample[] = [
  {
    id: 'server-api',
    tab: 'Create a ticket',
    filename: 'create-ticket.ts',
    title: 'Create a ticket from your server',
    summary:
      'Your backend creates the ticket and attaches context in one authenticated call.',
    points: [
      'API key per environment, shown once and stored hashed',
      'Idempotency key: a retry returns the original ticket',
      'Context sent server to server counts as verified',
    ],
    code: serverApi,
  },
  {
    id: 'identity-token',
    tab: 'Sign an identity token',
    filename: 'support-token.ts',
    title: 'Sign a short-lived identity token',
    summary: 'A JWT tells the help center who is signed in and which record they need help with.',
    points: [
      '`sub` is your stable user ID; identity is never matched on email',
      '`exp` at most five minutes ahead, `jti` accepted once',
      'Key ID in the header, so secrets rotate with overlap',
    ],
    code: identityToken,
  },
  {
    id: 'portal-link',
    tab: 'Open the help center',
    filename: 'open-help.ts',
    title: 'Deep-link into the hosted help center',
    summary: 'No widget or SDK to install: a link carries the signed token.',
    points: [
      'The token is exchanged for the help center’s own session',
      'It never sits in a URL that is logged or stored',
      'The same link works inside a mobile webview',
    ],
    code: portalLink,
  },
];
