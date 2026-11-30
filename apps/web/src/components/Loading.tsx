import { BRAND_NAME } from "../lib/brand.tsx";

// The one loading sign, used everywhere something is being fetched.
//
// The mark is drawn in its three pieces and each lights in turn, handing on to
// the next: a relay. Under it a baton runs along a track. For someone who has
// asked for less motion the mark simply sits there, fully lit, with the words.

/** The mark with its pieces lighting one after another. */
function RelayMark({ className }: { className: string }) {
  return (
    <svg viewBox="0 0 40 40" className={className} aria-hidden="true">
      <path className="relay-piece" fill="currentColor" d="M5 3h12v17H5z" />
      <path className="relay-piece relay-piece-2" fill="currentColor" d="M20 3h14L20 17z" />
      <path className="relay-piece relay-piece-3" fill="currentColor" d="M5 23h30l-8 9h-9l-9 7v-7H5z" />
    </svg>
  );
}

/**
 * - `page`: the whole screen, while the app itself is starting.
 * - `block` (the default): the middle of a panel or a list that is on its way.
 * - `inline`: beside or in place of a line of text.
 */
export function Loading({ size = "block", label = "Loading" }: { size?: "page" | "block" | "inline"; label?: string }) {
  if (size === "inline") {
    return (
      <span role="status" className="inline-flex items-center gap-2 align-middle text-muted">
        <RelayMark className="size-4 text-ink" />
        <span>{label}…</span>
      </span>
    );
  }
  const page = size === "page";
  return (
    <div role="status" className={page ? "grid h-full min-h-60 place-items-center bg-surface" : "grid place-items-center py-10"}>
      <div className="flex flex-col items-center">
        <span className={`relay-tile relative grid place-items-center bg-ink text-white ${page ? "size-16 rounded-[1.15rem]" : "size-11 rounded-xl"}`}>
          <RelayMark className={page ? "size-8" : "size-[22px]"} />
        </span>
        {page && <span className="mt-4 text-lg font-bold leading-none tracking-[-0.055em]">{BRAND_NAME}</span>}
        <span className={`relay-track relative overflow-hidden rounded-full bg-line ${page ? "mt-4 h-1 w-28" : "mt-3 h-[3px] w-16"}`} aria-hidden="true">
          <span className="relay-baton absolute inset-y-0 left-0 w-2/5 rounded-full bg-primary" />
        </span>
        <span className={page ? "mt-3 text-sm text-muted" : "mt-2 text-xs text-muted"}>{label}…</span>
      </div>
    </div>
  );
}
