// The product's name and mark, as on the home page (landing/src/components/ui/Logo.tsx).
// Change them there and here together.

export const BRAND_NAME = "LogaSupport";

const SITE_KEY = "lxp_site";

// Someone sent here from the home page (its Sign in, or its demo) came from the site the logo
// should lead back to. Remembered, because the product does not otherwise know where that is.
try {
  const from = document.referrer ? new URL(document.referrer).origin : null;
  const sent = window.location.pathname === "/demo" || new URLSearchParams(window.location.search).has("signin");
  if (sent && from && from !== window.location.origin) window.localStorage.setItem(SITE_KEY, from);
} catch {
  // No referrer to read, or storage is blocked: the logo falls back below.
}

/** The home page: where the product's logo leads. Set VITE_SITE_URL when the two are built for different addresses. */
export function siteUrl(): string {
  const set: string | undefined = import.meta.env.VITE_SITE_URL;
  if (set) return set;
  try {
    const remembered = window.localStorage.getItem(SITE_KEY);
    if (remembered) return remembered;
  } catch {
    // Fall through.
  }
  return import.meta.env.DEV ? "http://localhost:4310/" : "/";
}

export function BrandMark({ className = "h-9 w-10" }: { className?: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <path fill="currentColor" d="M5 3h12v17H5z M5 23h30l-8 9h-9l-9 7v-7H5z M20 3h14L20 17z" />
    </svg>
  );
}

/** The mark above the name, centred: the same lockup the home page uses. */
export function BrandLogo() {
  return (
    <a href={siteUrl()} aria-label={`${BRAND_NAME} home page`} className="inline-flex flex-col items-center gap-1 rounded-lg transition-opacity hover:opacity-75">
      <BrandMark />
      <span className="text-lg font-bold leading-none tracking-[-0.055em]">{BRAND_NAME}</span>
    </a>
  );
}
