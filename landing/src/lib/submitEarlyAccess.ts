/**
 * The single place an early-access sign-up leaves the page.
 *
 * It POSTs JSON to VITE_EARLY_ACCESS_ENDPOINT. There is deliberately no fallback:
 * if the endpoint is not configured the caller is told so, and success is reported
 * only when the endpoint answers with a 2xx status.
 */

export type EarlyAccessResult =
  | { status: 'success' }
  | { status: 'not_configured' }
  | { status: 'error'; message: string };

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_EMAIL_LENGTH = 254;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(value: string): boolean {
  const email = value.trim();
  return email.length > 0 && email.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(email);
}

export async function submitEarlyAccess(email: string): Promise<EarlyAccessResult> {
  const endpoint = import.meta.env.VITE_EARLY_ACCESS_ENDPOINT?.trim();

  if (!endpoint) {
    console.warn(
      '[early-access] VITE_EARLY_ACCESS_ENDPOINT is not set, so the sign-up was not sent anywhere. ' +
        'Set it in landing/.env.local (see .env.example) to connect the form.',
    );
    return { status: 'not_configured' };
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ email: email.trim(), source: 'landing-page' }),
      signal: controller.signal,
    });

    if (response.ok) {
      return { status: 'success' };
    }

    return {
      status: 'error',
      message: `We could not save your sign-up (the server answered ${response.status}). Please try again in a moment.`,
    };
  } catch (error) {
    const timedOut = error instanceof DOMException && error.name === 'AbortError';
    return {
      status: 'error',
      message: timedOut
        ? 'The sign-up request timed out. Please check your connection and try again.'
        : 'We could not reach the sign-up service. Please check your connection and try again.',
    };
  } finally {
    window.clearTimeout(timeout);
  }
}
