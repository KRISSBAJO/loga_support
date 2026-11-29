// The help center can also be shown inside another site's page, in the widget.
// There a cookie would be a third-party cookie, which browsers refuse, so the
// page keeps its own session token and sends it with every request.

/** True when this page is inside a frame on someone else's page. */
export const embedded = window.self !== window.top;

/**
 * The site whose page this frame is in. The browser says, not the page:
 * nothing the page around the frame does can change either answer.
 * Null when the browser tells us neither.
 */
export function embeddingSite(): string | null {
  const ancestors = window.location.ancestorOrigins;
  if (ancestors && ancestors.length > 0) return ancestors[0]!;
  try {
    return document.referrer ? new URL(document.referrer).origin : null;
  } catch {
    return null;
  }
}

/** Whether this frame may be shown where it is. `sites` null means anywhere. */
export function allowedHere(sites: string[] | null | undefined): boolean {
  if (!embedded || !sites) return true;
  const site = embeddingSite();
  // A browser that will not say where the frame is cannot be shown to be on the list.
  return site !== null && (sites.includes(site) || site === window.location.origin);
}

const KEY = "lxp-widget-session";

function stored(): string | null {
  try {
    return embedded ? window.sessionStorage.getItem(KEY) : null;
  } catch {
    return null;
  }
}

let token: string | null = stored();

export const sessionToken = () => token;

/** Kept for this tab only, so a reload inside the widget does not sign the customer out. */
export function setSessionToken(next: string | null): void {
  token = next;
  try {
    if (next) window.sessionStorage.setItem(KEY, next);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage is blocked here: the session simply lasts until the frame reloads.
  }
}

/** The header that carries the session when embedded. Empty for the full help center, which uses its cookie. */
export function sessionHeaders(): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {};
}

/** Asks the page that embeds the widget to close it. */
export function closeWidget(): void {
  window.parent.postMessage({ type: "logasupport:close" }, "*");
}
