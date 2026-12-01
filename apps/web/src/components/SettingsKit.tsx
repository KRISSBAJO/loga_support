import { ArrowLeft, type LucideIcon } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

// The building blocks every settings page is made of, so they all read as one
// product: calm white cards ruled into sections, small icon headings in quiet
// capitals, an icon tile for what a thing is, dashed empty states that say
// what to do next, and forms that open on their own page with a way back.
//
// Look at Settings, Applications and Settings, On call, New rota for the
// reference: they were built from these.

/** A card: one white surface. Sections inside are ruled off from each other. */
export const SETTINGS_CARD = "overflow-hidden rounded-3xl border border-line bg-surface shadow-card";

/** Padding for any band inside a card. Use with `border-t border-line` for every band after the first. */
export const CARD_BAND = "px-6 py-6 sm:px-7";

/** The small label above a field, or above a group of choices. */
export const FIELD_LABEL = "text-[11px] font-semibold uppercase tracking-[0.09em] text-muted";

/** Tones for an icon tile or a status pill. */
const TONES = {
  plain: "bg-stage text-ink",
  ink: "bg-ink text-white",
  primary: "bg-primary-soft text-primary-ink",
  good: "bg-verified-soft text-verified",
  warn: "bg-note text-note-ink",
  danger: "bg-danger-soft text-danger",
  muted: "bg-stage text-muted",
} as const;
export type Tone = keyof typeof TONES;

/** What a thing is, as a rounded square with its icon. */
export function IconTile({ icon: Icon, tone = "primary", size = "md" }: { icon: LucideIcon; tone?: Tone; size?: "sm" | "md" | "lg" }) {
  const box = size === "lg" ? "size-12 rounded-2xl" : size === "sm" ? "size-9 rounded-xl" : "size-11 rounded-2xl";
  return (
    <span className={`grid shrink-0 place-items-center ${box} ${TONES[tone]}`} aria-hidden="true">
      <Icon size={size === "sm" ? 16 : size === "lg" ? 20 : 19} />
    </span>
  );
}

/** A heading inside a card: a small icon and a title in quiet capitals, with anything that acts on the section to its right. */
export function SectionHeading({ icon: Icon, title, aside, id }: { icon?: LucideIcon; title: ReactNode; aside?: ReactNode; id?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h3 id={id} className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
        {Icon && <Icon size={13} aria-hidden="true" />}
        {title}
      </h3>
      {aside}
    </div>
  );
}

/** The top of a card: what it is, in an icon tile, its name and one line about it, and anything that acts on the whole card. */
export function CardHeader(props: { icon?: LucideIcon; tone?: Tone; title: ReactNode; description?: ReactNode; aside?: ReactNode; meta?: ReactNode; /** A logo in place of the icon tile, such as a connected service's own mark. */ logo?: { src: string; alt: string } }) {
  return (
    <header className={`flex flex-wrap items-start justify-between gap-4 ${CARD_BAND}`}>
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-4">
        {props.logo ? (
          <img src={props.logo.src} alt={props.logo.alt} className="size-11 shrink-0 rounded-2xl border border-line bg-surface p-0.5 shadow-card" />
        ) : (
          props.icon && <IconTile icon={props.icon} tone={props.tone ?? "primary"} />
        )}
        <div className="min-w-0">
          <h2 className="text-lg font-semibold tracking-tight">{props.title}</h2>
          {props.description && <p className="mt-1 text-[14px] leading-relaxed text-muted">{props.description}</p>}
          {props.meta && <div className="mt-2.5 flex flex-wrap items-center gap-2">{props.meta}</div>}
        </div>
      </div>
      {/* On a phone the buttons may wrap rather than be cut off at the card's edge. */}
      {props.aside && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:shrink-0">{props.aside}</div>}
    </header>
  );
}

/** A band of a card after the first: ruled off above. */
export function CardSection({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`border-t border-line ${CARD_BAND} ${className}`}>{children}</div>;
}

/** Nothing here yet, and what to do about it. */
export function EmptyState({ icon: Icon, title, children, action, tone = "muted" }: { icon: LucideIcon; title: ReactNode; children?: ReactNode; action?: ReactNode; tone?: Tone }) {
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-5">
      <span className={`grid size-10 shrink-0 place-items-center rounded-full ${TONES[tone]}`} aria-hidden="true">
        <Icon size={17} />
      </span>
      <div className="min-w-0 flex-1 basis-56 text-[13px] leading-relaxed text-muted">
        <p className="font-semibold text-ink">{title}</p>
        {children}
      </div>
      {action}
    </div>
  );
}

/** A small rounded label for a state: On, Verified, Failing, Draft. */
export function StatusPill({ tone = "plain", dot = false, children }: { tone?: Tone; dot?: boolean; children: ReactNode }) {
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${TONES[tone]}`}>
      {dot && <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />}
      {children}
    </span>
  );
}

/** A row in a card's list: a tile or avatar, what it is, and its actions. */
export const LIST_ROW = "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-line bg-surface px-4 py-3.5";

/** One choice out of a few, as a single rounded bar. Fits on one line. */
export function Segmented<T extends string | number>(props: { options: readonly (readonly [T, string])[]; value: T; onChange: (next: T) => void; label?: string }) {
  return (
    <div role="radiogroup" aria-label={props.label} className="inline-grid auto-cols-fr grid-flow-col gap-1 rounded-full bg-stage p-1">
      {props.options.map(([value, text]) => (
        <button
          key={String(value)}
          type="button"
          role="radio"
          aria-checked={props.value === value}
          onClick={() => props.onChange(value)}
          className={`h-8 whitespace-nowrap rounded-full px-2.5 text-xs font-semibold transition-colors sm:px-3.5 ${
            props.value === value ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"
          }`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** The way back from a page opened from another one. */
export function BackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="-ml-2 mb-3 inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[13px] font-medium text-muted transition-colors hover:text-ink">
      <ArrowLeft size={14} aria-hidden="true" />
      {label}
    </button>
  );
}

/**
 * A form on its own page: a way back, a header saying what is being made,
 * the fields, and a footer with a note on the left and the actions on the
 * right. Forms are never left open on a page; they are opened from a button.
 */
export function FormPage(props: {
  back: { label: string; onClick: () => void };
  icon: LucideIcon;
  tone?: Tone;
  title: ReactNode;
  description?: ReactNode;
  onSubmit?: (event: FormEvent) => void;
  children: ReactNode;
  /** Shown on the right of the body, for a preview of what will happen. */
  side?: ReactNode;
  note?: ReactNode;
  actions: ReactNode;
  wide?: boolean;
}) {
  const body = (
    <>
      <header className="flex items-start gap-4 border-b border-line px-7 py-6">
        <IconTile icon={props.icon} tone={props.tone ?? "primary"} />
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight">{props.title}</h2>
          {props.description && <p className="mt-1 leading-relaxed text-muted">{props.description}</p>}
        </div>
      </header>
      {props.side ? (
        <div className="grid md:grid-cols-[1fr_18rem]">
          <div className="space-y-7 px-7 py-6">{props.children}</div>
          <aside className="border-t border-line bg-stage px-6 py-6 md:border-l md:border-t-0">{props.side}</aside>
        </div>
      ) : (
        <div className="space-y-7 px-7 py-6">{props.children}</div>
      )}
      <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-7 py-4">
        <div className="max-w-md text-xs leading-relaxed text-muted">{props.note}</div>
        <div className="flex flex-wrap gap-2">{props.actions}</div>
      </footer>
    </>
  );
  const width = props.wide || props.side ? "max-w-4xl" : "max-w-2xl";
  return (
    <>
      <BackLink {...props.back} />
      {props.onSubmit ? (
        <form onSubmit={props.onSubmit} className={`${SETTINGS_CARD} ${width}`}>
          {body}
        </form>
      ) : (
        <section className={`${SETTINGS_CARD} ${width}`}>{body}</section>
      )}
    </>
  );
}

/** A labelled field: the quiet capitals label, the control, and an optional hint under it. */
export function Field({ label, hint, children, optional }: { label: ReactNode; hint?: ReactNode; children: ReactNode; optional?: boolean }) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>
        {label}
        {optional && <span className="ml-1.5 font-medium normal-case tracking-normal">(optional)</span>}
      </span>
      <span className="mt-2 block">{children}</span>
      {hint && <span className="mt-1.5 block text-xs leading-relaxed text-muted">{hint}</span>}
    </label>
  );
}

/** A setting that is on or off: what it does on the left, the switch on the right. */
export function ToggleRow({ title, children, control }: { title: ReactNode; children?: ReactNode; control: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-6 py-4 first:pt-0 last:pb-0 [&+&]:border-t [&+&]:border-line">
      <div className="min-w-0">
        <p className="font-semibold">{title}</p>
        {children && <div className="mt-0.5 text-[13px] leading-relaxed text-muted">{children}</div>}
      </div>
      <div className="shrink-0 pt-0.5">{control}</div>
    </div>
  );
}

/** A number that matters, with what it counts. For summaries at the top of a page. */
export function Stat({ label, value, tone }: { label: ReactNode; value: ReactNode; tone?: "danger" | "good" | "warn" }) {
  const ink = tone === "danger" ? "text-danger" : tone === "good" ? "text-verified" : tone === "warn" ? "text-note-ink" : "text-ink";
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3.5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums tracking-tight ${ink}`}>{value}</p>
    </div>
  );
}
