import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { BRAND_NAME, BrandMark, siteUrl } from "../lib/brand.tsx";
import { Search } from "lucide-react";
import { openGlobalSearch, SEARCH_SHORTCUT } from "./GlobalSearch.tsx";

// The frame every signed-in screen shares: a warm grey sidebar beside rounded
// white panels, as on the home page.

export const RAIL = "shrink-0 flex-col rounded-[1.75rem] bg-stage";
export const PANEL = "overflow-hidden rounded-[1.75rem] border border-line bg-surface";
export const railIcon = "size-8 text-muted hover:bg-ink/5 hover:text-ink";

/** The mark with two lines beside it: whose space this is, and which part of it. */
/** The way into the global search, as a field-shaped button: the same in every rail. */
export function SearchButton({ collapsed }: { collapsed?: boolean }) {
  if (collapsed) {
    return (
      <button type="button" onClick={openGlobalSearch} aria-label={`Search (${SEARCH_SHORTCUT})`} title={`Search (${SEARCH_SHORTCUT})`} className="mx-auto mb-1 grid size-10 place-items-center rounded-xl text-muted transition-colors hover:bg-ink/5 hover:text-ink">
        <Search size={17} aria-hidden="true" />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={openGlobalSearch}
      className="mb-1 flex h-9 w-full items-center gap-2 rounded-xl border border-line bg-surface px-3 text-left text-[13px] text-muted shadow-sm transition-colors hover:border-line-strong hover:text-ink"
    >
      <Search size={14} aria-hidden="true" />
      <span className="flex-1">Search</span>
      <kbd className="rounded-md border border-line px-1.5 font-sans text-[10px] font-semibold">{SEARCH_SHORTCUT}</kbd>
    </button>
  );
}

export function RailBrand({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <>
    <div className="flex items-center gap-3 px-1 pb-2 pt-1">
      <a href={siteUrl()} target="_top" aria-label={`${BRAND_NAME} home page`} title={`${BRAND_NAME} home page`} className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-white transition-opacity hover:opacity-80">
        <BrandMark className="h-5 w-5" />
      </a>
      <div className="min-w-0 flex-1">
        <p className="truncate text-[15px] font-semibold leading-tight tracking-tight">{title}</p>
        <p className="mt-0.5 text-xs text-muted">{subtitle}</p>
      </div>
    </div>
    <SearchButton />
    </>
  );
}

export function NavHeading(props: { collapsed?: boolean; children: ReactNode; action?: { label: string; onClick: () => void } }) {
  // Collapsed, a group is marked by a hairline instead of its name.
  if (props.collapsed) return <div className="mx-auto my-3 h-px w-6 bg-line-strong" aria-hidden="true" />;
  return (
    <div className="flex items-baseline justify-between gap-2 px-2.5 pb-1.5 pt-5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">{props.children}</p>
      {props.action && (
        <button onClick={props.action.onClick} className="text-xs font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
          {props.action.label}
        </button>
      )}
    </div>
  );
}

export function NavItem(props: {
  collapsed?: boolean;
  icon: LucideIcon;
  label: string;
  count: number | null;
  active: boolean;
  onClick: () => void;
}) {
  // Compact rows: the one that is open is a soft grey bar, as in most tools people already know.
  const tone = props.active ? "bg-ink/[0.09] text-ink" : "text-ink/80 hover:bg-ink/[0.05] hover:text-ink";
  if (props.collapsed) {
    return (
      <button
        onClick={props.onClick}
        aria-current={props.active ? "page" : undefined}
        aria-label={props.count ? `${props.label}, ${props.count}` : props.label}
        title={props.label}
        className={`relative mx-auto grid size-9 place-items-center rounded-lg transition-colors ${tone}`}
      >
        <props.icon size={17} aria-hidden="true" />
        {props.count !== null && props.count > 0 && (
          <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-ink px-1 text-[10px] font-semibold leading-none tabular-nums text-white">
            {props.count}
          </span>
        )}
      </button>
    );
  }
  return (
    <button
      onClick={props.onClick}
      aria-current={props.active ? "page" : undefined}
      className={`flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium transition-colors ${tone}`}
    >
      <props.icon size={16} className="shrink-0" aria-hidden="true" />
      <span className="truncate">{props.label}</span>
      {props.count !== null && (
        <span className={`ml-auto text-xs tabular-nums ${props.active ? "font-semibold" : "text-muted"}`}>{props.count}</span>
      )}
    </button>
  );
}

/** The heading block at the top of a settings or console page. */
export function PageHeading({ trail, title, children }: { trail: string; title: string; children?: ReactNode }) {
  return (
    <header className="mb-8">
      <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{trail}</p>
      <h1 className="mt-2 text-[2rem] font-medium leading-tight tracking-[-0.035em]">{title}</h1>
      {children && <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-muted">{children}</p>}
    </header>
  );
}

/** A small label above a group, in the mono style the home page uses. */
export function Eyebrow({ children }: { children: ReactNode }) {
  return <h3 className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{children}</h3>;
}
