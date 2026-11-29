// The product's name and mark, as on the home page (landing/src/components/ui/Logo.tsx).
// Change them there and here together.

export const BRAND_NAME = "LogaSupport";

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
    <span className="inline-flex flex-col items-center gap-1">
      <BrandMark />
      <span className="text-lg font-bold leading-none tracking-[-0.055em]">{BRAND_NAME}</span>
    </span>
  );
}
