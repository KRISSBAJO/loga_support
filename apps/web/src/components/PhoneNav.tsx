import { Menu, Search } from "lucide-react";
import { openGlobalSearch } from "./GlobalSearch.tsx";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

// On a phone the side rail does not fit beside a page. Each page then gets a
// slim bar with a menu button, and the rail slides in over the page as a
// drawer, closing again when something in it is chosen. On a wider screen
// nothing changes: the rail sits beside the page as before.

type Breakpoint = "md" | "lg";

// Written out in full so the styles are found when the CSS is built.
const DRAWER: Record<Breakpoint, { open: string; shut: string; bar: string; backdrop: string; page: string }> = {
  md: {
    open: "flex max-md:fixed max-md:inset-y-3 max-md:left-3 max-md:z-50 max-md:w-[min(18rem,calc(100vw-1.5rem))] max-md:overflow-y-auto max-md:shadow-2xl",
    shut: "hidden md:flex",
    bar: "md:hidden",
    backdrop: "md:hidden",
    page: "flex-col md:flex-row",
  },
  lg: {
    open: "flex max-lg:fixed max-lg:inset-y-3 max-lg:left-3 max-lg:z-50 max-lg:w-[min(18rem,calc(100vw-1.5rem))] max-lg:overflow-y-auto max-lg:shadow-2xl",
    shut: "hidden lg:flex",
    bar: "lg:hidden",
    backdrop: "lg:hidden",
    page: "flex-col lg:flex-row",
  },
};

export interface PhoneNav {
  open: boolean;
  show: () => void;
  hide: () => void;
  /** For the rail: hidden on a phone until opened, then a drawer. Below the breakpoint only. */
  rail: string;
  /** For the page around the rail: a column on a phone, so the bar sits above the page. */
  page: string;
  /** Closes the drawer once a section, view or link in it is chosen. */
  onRailClick: (event: MouseEvent<HTMLElement>) => void;
  breakpoint: Breakpoint;
}

export function usePhoneNav(breakpoint: Breakpoint = "md"): PhoneNav {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const styles = DRAWER[breakpoint];
  return {
    open,
    show: () => setOpen(true),
    hide: () => setOpen(false),
    rail: open ? styles.open : styles.shut,
    page: styles.page,
    onRailClick: (event) => {
      if ((event.target as HTMLElement).closest("button, a, [role=option]") && !(event.target as HTMLElement).closest("[data-keeps-drawer]")) setOpen(false);
    },
    breakpoint,
  };
}

/** The bar a phone shows above a page: the menu button, and what this page is. Nothing on a wider screen. */
export function PhoneBar({ nav, title, subtitle, children }: { nav: PhoneNav; title: string; subtitle?: string; children?: ReactNode }) {
  const styles = DRAWER[nav.breakpoint];
  return (
    <>
      <div className={`${styles.bar} flex shrink-0 items-center gap-2.5 px-1 pt-0.5`}>
        <button
          type="button"
          onClick={nav.show}
          aria-label="Open the menu"
          aria-expanded={nav.open}
          className="grid size-10 shrink-0 place-items-center rounded-xl bg-stage text-ink transition-colors hover:bg-ink/10"
        >
          <Menu size={18} aria-hidden="true" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold leading-tight tracking-tight">{title}</p>
          {subtitle && <p className="truncate text-xs text-muted">{subtitle}</p>}
        </div>
        {children}
        <button
          type="button"
          onClick={openGlobalSearch}
          aria-label="Search"
          className="grid size-10 shrink-0 place-items-center rounded-xl bg-stage text-ink transition-colors hover:bg-ink/10"
        >
          <Search size={18} aria-hidden="true" />
        </button>
      </div>
      {nav.open && <div className={`${styles.backdrop} fixed inset-0 z-40 bg-ink/30 backdrop-blur-[2px]`} onClick={nav.hide} aria-hidden="true" />}
    </>
  );
}
