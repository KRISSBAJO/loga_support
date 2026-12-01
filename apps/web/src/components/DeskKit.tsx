import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

// Pieces for the desk's working pages (inbox, activity, channels, alerts,
// incidents, customers, knowledge, views, search, reports), so they read as
// one product with the settings pages. The settings kit
// (components/SettingsKit.tsx) is shared with these: IconTile, StatusPill,
// EmptyState, SectionHeading, Stat, Segmented, FormPage, SETTINGS_CARD.
//
// The desk's look: the rail on the left, a white panel on the right holding
// a calm page header, a toolbar with the count and actions, and lists whose
// rows are generous, with a leading tile or avatar, a bold title, one quiet
// meta line and pills for state. Unread or urgent rows are tinted, not boxed
// in heavy colour.

/** The top of a working page: an icon tile, the title, a line about it, and the page's main actions. */
export function DeskHeader(props: { icon?: LucideIcon; title: ReactNode; description?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-4">
        {props.icon && (
          <span className="hidden size-12 shrink-0 place-items-center rounded-2xl bg-ink text-white sm:grid" aria-hidden="true">
            <props.icon size={20} />
          </span>
        )}
        <div className="min-w-0">
          {props.eyebrow && <p className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">{props.eyebrow}</p>}
          <h1 className="text-[1.5rem] font-semibold leading-tight tracking-[-0.03em] sm:text-[1.75rem]">{props.title}</h1>
          {props.description && <p className="mt-1.5 max-w-2xl text-[14px] leading-relaxed text-muted">{props.description}</p>}
        </div>
      </div>
      {/* On a phone the actions may wrap onto more lines rather than run off the edge. */}
      {props.actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:shrink-0">{props.actions}</div>}
    </header>
  );
}

/** The line above a list: how many there are on the left, what can be done to them on the right. */
export function Toolbar({ children, actions }: { children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-3 flex min-h-9 flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px] text-muted">{children}</div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** A short choice of what to show, as chips. For filters that are not in the rail, or on small screens. */
export function FilterChips<T extends string>(props: { items: readonly { id: T; label: string; count?: number | null }[]; value: T; onChange: (next: T) => void; label: string; className?: string }) {
  return (
    <div role="tablist" aria-label={props.label} className={`flex flex-wrap gap-1.5 ${props.className ?? ""}`}>
      {props.items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={props.value === item.id}
          onClick={() => props.onChange(item.id)}
          className={`inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold transition-colors ${
            props.value === item.id ? "bg-ink text-white" : "bg-stage text-muted hover:text-ink"
          }`}
        >
          {item.label}
          {item.count != null && <span className={`tabular-nums ${props.value === item.id ? "text-white/70" : ""}`}>{item.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** A list in a card, its rows ruled off from each other. */
export const LIST_CARD = "divide-y divide-line overflow-hidden rounded-3xl border border-line bg-surface shadow-card";

/** A row in a LIST_CARD. Add DESK_ROW_UNREAD for something new or needing attention. */
export const DESK_ROW = "flex items-start gap-3.5 px-5 py-4 transition-colors hover:bg-canvas";
export const DESK_ROW_UNREAD = "bg-primary-soft/40";

/** The small square that says what kind of thing a row is. */
export function RowTile({ icon: Icon, tone = "plain" }: { icon: LucideIcon; tone?: "plain" | "primary" | "warn" | "danger" | "good" | "ink" }) {
  const tones = {
    plain: "bg-stage text-ink",
    primary: "bg-primary-soft text-primary-ink",
    warn: "bg-note text-note-ink",
    danger: "bg-danger-soft text-danger",
    good: "bg-verified-soft text-verified",
    ink: "bg-ink text-white",
  } as const;
  return (
    <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${tones[tone]}`} aria-hidden="true">
      <Icon size={16} />
    </span>
  );
}

/** A quiet line of facts under a row's title, separated by dots. Empty entries are left out. */
export function Meta({ children }: { children: ReactNode[] }) {
  const parts = children.filter((part) => part !== null && part !== undefined && part !== false && part !== "");
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted">
      {parts.map((part, index) => (
        <span key={index} className="inline-flex items-center gap-1.5">
          {index > 0 && <span aria-hidden="true">·</span>}
          {part}
        </span>
      ))}
    </p>
  );
}

/** Where a working page's content sits inside the panel: centred, with room around it. */
export const DESK_PAGE = "mx-auto max-w-4xl px-5 py-8 sm:px-10 sm:py-10";
