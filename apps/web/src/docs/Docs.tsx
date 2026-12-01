import { ArrowLeft, ArrowRight, ArrowUp, ChevronDown, CornerDownLeft, FileText, Hash, Menu, Pencil, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BRAND_NAME, BrandMark, siteUrl } from "../lib/brand.tsx";
import { Blocks, DocLink, type LinkContext } from "./MarkdownView.tsx";
import { GROUPS, LEGACY_ANCHORS, PAGES, fill, headingsOf, hrefOf, pageByPath, search, searchTerms, usesPlaceholders, type DocPage, type Heading, type Placeholders, type SearchResult } from "./content.ts";
import { parseMarkdown } from "./markdown.ts";

// The docs, at /docs: how to use the product and how to build against it.
// The words are Markdown (./content and docs/api/agent-api.md); this file is
// only the frame around them.

const WORKSPACE_KEY = "lxp_docs_workspace";

function readLocation() {
  const path = window.location.pathname.replace(/^\/docs\/?/, "").replace(/\/+$/, "");
  return { path, hash: decodeURIComponent(window.location.hash.slice(1)) };
}

function initialWorkspace() {
  try {
    return window.localStorage.getItem(WORKSPACE_KEY) || "your-workspace";
  } catch {
    return "your-workspace";
  }
}

export function Docs() {
  const [where, setWhere] = useState(readLocation);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  // The old one-page guide's anchors (/docs#webhooks) lead to where those words are now.
  useEffect(() => {
    if (where.path === "" && LEGACY_ANCHORS[where.hash]) {
      const target = LEGACY_ANCHORS[where.hash]!;
      window.history.replaceState(null, "", target);
      setWhere(readLocation());
    }
  }, [where]);

  const navigate = useCallback((href: string) => {
    const url = new URL(href, window.location.href);
    const samePage = url.pathname === window.location.pathname;
    window.history.pushState(null, "", url.pathname + url.hash);
    setWhere(readLocation());
    setMenuOpen(false);
    if (!url.hash && !samePage) window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    const onPop = () => setWhere(readLocation());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // ⌘K, Ctrl+K or / opens search from anywhere.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if ((event.key === "k" && (event.metaKey || event.ctrlKey)) || (event.key === "/" && !typing)) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const page = pageByPath.get(where.path) ?? null;
  const slug = workspace.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "your-workspace";
  const values: Placeholders = useMemo(
    () => ({ workspace: slug, origin: window.location.origin, help: `${window.location.protocol}//${slug}.help.${window.location.host}` }),
    [slug],
  );
  const blocks = useMemo(() => (page ? parseMarkdown(fill(page.markdown, values)) : []), [page, values]);
  const headings = useMemo(() => headingsOf(blocks), [blocks]);
  const context: LinkContext = useMemo(() => ({ navigate }), [navigate]);

  useEffect(() => {
    document.title = page ? (page.path ? `${page.title} · ${BRAND_NAME} Docs` : `${BRAND_NAME} Docs`) : `Not found · ${BRAND_NAME} Docs`;
  }, [page]);

  // Land on the heading the address names, once the page is drawn.
  useEffect(() => {
    if (!where.hash) return;
    const frame = window.requestAnimationFrame(() => document.getElementById(where.hash)?.scrollIntoView({ block: "start" }));
    return () => window.cancelAnimationFrame(frame);
  }, [where]);

  // Keep the current page visible in the sidebar, which scrolls on its own.
  const sidebar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = sidebar.current;
    const current = box?.querySelector<HTMLElement>("[aria-current='page']")?.closest("a");
    if (!box || !current) return;
    const top = current.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    if (top < box.scrollTop + 40 || top > box.scrollTop + box.clientHeight - 80) box.scrollTop = top - box.clientHeight / 3;
  }, [where.path]);

  const closeMenu = useCallback(() => setMenuOpen(false), []);
  const searchFromMenu = useCallback(() => {
    setMenuOpen(false);
    setSearchOpen(true);
  }, []);

  const changeWorkspace = (value: string) => {
    setWorkspace(value);
    try {
      window.localStorage.setItem(WORKSPACE_KEY, value);
    } catch {
      // Not remembered, which is fine.
    }
  };

  return (
    <div className="min-h-full bg-surface text-ink">
      <Header onSearch={() => setSearchOpen(true)} onMenu={() => setMenuOpen(true)} context={context} />

      <div className="mx-auto flex w-full max-w-[90rem] gap-10 px-5 sm:px-8 xl:gap-14">
        <aside className="hidden w-60 shrink-0 lg:block">
          <div ref={sidebar} className="quiet-scroll sticky top-16 max-h-[calc(100dvh-4rem)] overflow-y-auto pb-16 pr-2 pt-8">
            <Sidebar current={where.path} context={context} />
          </div>
        </aside>

        <main id="docs-content" className="min-w-0 flex-1 pb-28 pt-8 sm:pt-12">
          {page ? (
            <Article page={page} blocks={blocks} headings={headings} context={context} workspace={slug} onWorkspace={changeWorkspace} onSearch={() => setSearchOpen(true)} />
          ) : (
            <NotFound context={context} onSearch={() => setSearchOpen(true)} />
          )}
        </main>

        {page && page.layout !== "home" && (
          <aside className="hidden w-56 shrink-0 xl:block">
            <div className="sticky top-16 pt-12">
              <Outline headings={headings} />
            </div>
          </aside>
        )}
      </div>

      {menuOpen && <MobileMenu current={where.path} context={context} onClose={closeMenu} onSearch={searchFromMenu} />}
      {searchOpen && <SearchDialog onClose={() => setSearchOpen(false)} context={context} />}
    </div>
  );
}

// ---- Header ----

function SearchTrigger({ onSearch, wide = false }: { onSearch: () => void; wide?: boolean }) {
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <button
      type="button"
      onClick={onSearch}
      className={`group flex items-center gap-2.5 rounded-xl border border-line bg-canvas/70 text-left text-sm text-muted transition-colors hover:border-line-strong hover:bg-surface ${
        wide ? "h-12 w-full max-w-md px-4" : "h-9 w-full max-w-xs px-3"
      }`}
    >
      <Search size={wide ? 17 : 15} aria-hidden="true" />
      <span className="flex-1">Search the docs</span>
      <kbd className="hidden rounded-md border border-line bg-surface px-1.5 py-0.5 font-mono text-[10.5px] text-muted sm:inline">{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}

function Header({ onSearch, onMenu, context }: { onSearch: () => void; onMenu: () => void; context: LinkContext }) {
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface/85 backdrop-blur-xl backdrop-saturate-150">
      <div className="mx-auto flex h-16 max-w-[90rem] items-center gap-4 px-5 sm:px-8">
        <div className="flex w-auto items-center gap-3 lg:w-60 lg:shrink-0">
          <DocLink href="/docs" context={context} className="flex items-center gap-2.5 rounded-lg">
            <span className="grid size-8 place-items-center rounded-[10px] bg-ink text-primary">
              <BrandMark className="h-4 w-4" />
            </span>
            <span className="text-[15px] font-semibold tracking-[-0.03em] text-ink">{BRAND_NAME}</span>
            <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary-ink">Docs</span>
          </DocLink>
        </div>
        <div className="hidden flex-1 md:block">
          <SearchTrigger onSearch={onSearch} />
        </div>
        <nav aria-label="Elsewhere" className="ml-auto hidden items-center gap-1 text-sm md:flex">
          <DocLink href="/docs/build/connect" context={context} className="rounded-lg px-3 py-2 font-medium text-muted transition-colors hover:text-ink">
            Build
          </DocLink>
          <DocLink href="/docs/reference/agent-api" context={context} className="rounded-lg px-3 py-2 font-medium text-muted transition-colors hover:text-ink">
            API reference
          </DocLink>
          <a href={siteUrl()} className="rounded-lg px-3 py-2 font-medium text-muted transition-colors hover:text-ink">
            Home
          </a>
          <a href="/" className="ml-2 rounded-full bg-ink px-4 py-2 text-[13px] font-semibold text-white transition-opacity hover:opacity-85">
            Open the desk
          </a>
        </nav>
        <div className="ml-auto flex items-center gap-1 md:hidden">
          <button type="button" onClick={onSearch} aria-label="Search the docs" className="grid size-10 place-items-center rounded-xl text-ink hover:bg-canvas">
            <Search size={19} aria-hidden="true" />
          </button>
          <button type="button" onClick={onMenu} aria-label="Open the docs menu" className="grid size-10 place-items-center rounded-xl text-ink hover:bg-canvas lg:hidden">
            <Menu size={20} aria-hidden="true" />
          </button>
        </div>
        <button type="button" onClick={onMenu} aria-label="Open the docs menu" className="hidden size-10 place-items-center rounded-xl text-ink hover:bg-canvas md:grid lg:hidden">
          <Menu size={20} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

// ---- Sidebar ----

function Sidebar({ current, context }: { current: string; context: LinkContext }) {
  return (
    <nav aria-label="Docs" className="space-y-8 text-[14px]">
      {GROUPS.map((group) => {
        const pages = PAGES.filter((page) => page.group === group);
        if (pages.length === 0) return null;
        return (
          <div key={group}>
            <p className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted/80">{group}</p>
            <ul className="space-y-px">
              {pages.map((page) => {
                const active = page.path === current;
                return (
                  <li key={page.path}>
                    <DocLink
                      href={hrefOf(page)}
                      context={context}
                      className={`relative block rounded-lg px-3 py-[7px] leading-snug transition-colors ${
                        active ? "bg-primary-soft font-semibold text-primary-ink" : "text-ink/70 hover:bg-canvas hover:text-ink"
                      }`}
                    >
                      {active && <span aria-hidden="true" className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-primary" />}
                      <span aria-current={active ? "page" : undefined}>{page.nav}</span>
                    </DocLink>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

function MobileMenu({ current, context, onClose, onSearch }: { current: string; context: LinkContext; onClose: () => void; onSearch: () => void }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    // Show the current page in the list. Set by hand: scrollIntoView during the slide-in would also scroll sideways.
    const frame = window.requestAnimationFrame(() => {
      const box = panel.current;
      const current = box?.querySelector<HTMLElement>("[aria-current='page']");
      if (box && current) box.scrollTop = Math.max(0, current.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2);
      box?.focus({ preventScroll: true });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Docs menu">
      <button type="button" aria-label="Close the menu" onClick={onClose} className="docs-fade absolute inset-0 bg-ink/30 backdrop-blur-[2px]" />
      <div ref={panel} tabIndex={-1} className="docs-drawer quiet-scroll absolute inset-y-0 left-0 flex w-[min(20rem,88vw)] flex-col overflow-y-auto overflow-x-hidden bg-surface shadow-lift outline-none">
        <div className="sticky top-0 z-10 flex h-16 items-center justify-between border-b border-line bg-surface/95 px-5 backdrop-blur">
          <span className="flex items-center gap-2.5 text-[15px] font-semibold tracking-[-0.03em]">
            <span className="grid size-8 place-items-center rounded-[10px] bg-ink text-primary">
              <BrandMark className="h-4 w-4" />
            </span>
            {BRAND_NAME} Docs
          </span>
          <button type="button" onClick={onClose} aria-label="Close the menu" className="grid size-9 place-items-center rounded-xl hover:bg-canvas">
            <X size={19} aria-hidden="true" />
          </button>
        </div>
        <div className="space-y-6 px-3 py-5">
          <div className="px-2">
            <SearchTrigger onSearch={onSearch} />
          </div>
          <Sidebar current={current} context={context} />
          <div className="flex flex-col gap-2 border-t border-line px-3 pt-5 text-sm">
            <a href={siteUrl()} className="font-medium text-muted hover:text-ink">
              {BRAND_NAME} home
            </a>
            <a href="/" className="font-medium text-muted hover:text-ink">
              Open the desk
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- The page ----

function neighbours(page: DocPage) {
  const index = PAGES.indexOf(page);
  return { previous: PAGES[index - 1] ?? null, next: PAGES[index + 1] ?? null };
}

function Article({
  page,
  blocks,
  headings,
  context,
  workspace,
  onWorkspace,
  onSearch,
}: {
  page: DocPage;
  blocks: ReturnType<typeof parseMarkdown>;
  headings: Heading[];
  context: LinkContext;
  workspace: string;
  onWorkspace: (value: string) => void;
  onSearch: () => void;
}) {
  const { previous, next } = neighbours(page);
  const home = page.layout === "home";
  return (
    <article className={home ? "mx-auto max-w-[52rem]" : "mx-auto max-w-[46rem] xl:mx-0"}>
      {home ? (
        <div className="relative overflow-hidden rounded-[28px] bg-ink px-6 py-12 text-white sm:px-12 sm:py-16">
          <div aria-hidden="true" className="pointer-events-none absolute -right-24 -top-24 size-[26rem] rounded-full bg-primary/25 blur-3xl" />
          <div aria-hidden="true" className="pointer-events-none absolute -bottom-32 left-10 size-[20rem] rounded-full bg-primary/10 blur-3xl" />
          <div aria-hidden="true" className="docs-grid pointer-events-none absolute inset-0 opacity-[0.07]" />
          <p className="relative font-mono text-[11px] uppercase tracking-[0.18em] text-primary">{BRAND_NAME} documentation</p>
          <h1 className="relative mt-4 max-w-xl text-[2.4rem] font-semibold leading-[1.02] tracking-[-0.045em] sm:text-[3.4rem]">{page.title}</h1>
          <p className="relative mt-5 max-w-xl text-[17px] leading-relaxed text-white/70">{page.description}</p>
          <div className="relative mt-8 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onSearch}
              className="flex h-12 w-full max-w-sm items-center gap-3 rounded-2xl bg-white/10 px-4 text-left text-sm text-white/70 ring-1 ring-white/15 backdrop-blur transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-white"
            >
              <Search size={17} aria-hidden="true" />
              <span className="flex-1">Search guides and the API</span>
              <kbd className="hidden rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[10.5px] sm:inline">/</kbd>
            </button>
            <DocLink href="/docs/get-started/quickstart" context={context} className="inline-flex h-12 items-center gap-2 rounded-2xl bg-primary px-5 text-sm font-semibold text-on-primary transition-colors hover:bg-primary-hover">
              Start here <ArrowRight size={16} aria-hidden="true" />
            </DocLink>
          </div>
        </div>
      ) : (
        <header className="mb-10">
          <p className="flex items-center gap-2 text-[13px] font-semibold text-primary-ink">
            {page.group}
            {page.group === "Agent API reference" && page.order > 0 && <span className="font-mono text-[11px] font-medium text-muted">§{page.order}</span>}
          </p>
          <h1 className="mt-3 text-[2.25rem] font-semibold leading-[1.08] tracking-[-0.04em] text-ink sm:text-[2.75rem]">{page.title}</h1>
          {page.description && <p className="mt-4 text-[17.5px] leading-[1.65] text-muted">{page.description}</p>}
          {usesPlaceholders(page) && <WorkspaceChip workspace={workspace} onChange={onWorkspace} />}
        </header>
      )}

      {!home && headings.length > 2 && <MobileOutline headings={headings} />}

      <div className={home ? "mt-14" : ""}>
        <Blocks blocks={blocks} context={context} />
      </div>

      {page.source.includes("agent-api") && (
        <p className="mt-14 flex items-center gap-2 rounded-xl bg-canvas px-4 py-3 text-[13px] text-muted">
          <FileText size={14} aria-hidden="true" />
          <span>
            Generated from <code className="font-mono text-[12px] text-ink">{page.source}</code>, the contract kept in step with the API's routes.
          </span>
        </p>
      )}

      <nav aria-label="More pages" className="mt-16 grid gap-3 border-t border-line pt-8 sm:grid-cols-2">
        {previous ? <Pager page={previous} direction="previous" context={context} /> : <span />}
        {next && <Pager page={next} direction="next" context={context} />}
      </nav>
    </article>
  );
}

function Pager({ page, direction, context }: { page: DocPage; direction: "previous" | "next"; context: LinkContext }) {
  const forward = direction === "next";
  return (
    <DocLink
      href={hrefOf(page)}
      context={context}
      className={`group flex flex-col gap-1 rounded-2xl border border-line px-5 py-4 transition-[border-color,box-shadow] hover:border-primary hover:shadow-card ${forward ? "items-end text-right sm:col-start-2" : ""}`}
    >
      <span className="flex items-center gap-1.5 text-xs font-medium text-muted">
        {!forward && <ArrowLeft size={13} className="transition-transform group-hover:-translate-x-0.5" aria-hidden="true" />}
        {forward ? "Next" : "Previous"}
        {forward && <ArrowRight size={13} className="transition-transform group-hover:translate-x-0.5" aria-hidden="true" />}
      </span>
      <span className="text-[15px] font-semibold tracking-tight text-ink">{page.nav}</span>
    </DocLink>
  );
}

function WorkspaceChip({ workspace, onChange }: { workspace: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(workspace);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => !box.current?.contains(event.target as Node) && setOpen(false);
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={box} className="relative mt-6 inline-block">
      <button
        type="button"
        onClick={() => {
          setDraft(workspace);
          setOpen((value) => !value);
        }}
        aria-expanded={open}
        className="inline-flex items-center gap-2 rounded-full border border-line bg-canvas py-1.5 pl-3 pr-2 text-[13px] text-muted transition-colors hover:border-line-strong hover:bg-surface"
      >
        Examples use
        <code className="font-mono text-[12.5px] text-ink">{workspace}</code>
        <span className="grid size-6 place-items-center rounded-full bg-surface text-ink shadow-card">
          <Pencil size={11} aria-hidden="true" />
        </span>
        <span className="sr-only">Change the workspace address in the examples</span>
      </button>
      {open && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onChange(draft);
            setOpen(false);
          }}
          className="absolute left-0 top-full z-20 mt-2 w-[min(20rem,calc(100vw-2.5rem))] rounded-2xl border border-line bg-surface p-4 shadow-lift"
        >
          <label htmlFor="docs-workspace" className="text-sm font-semibold text-ink">
            Your workspace address
          </label>
          <p className="mt-1 text-[13px] leading-relaxed text-muted">The examples on these pages are rewritten to use it. It stays in this browser.</p>
          <input
            id="docs-workspace"
            autoFocus
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={false}
            className="mt-3 h-10 w-full rounded-xl border border-line bg-surface px-3 font-mono text-[13px]"
          />
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" onClick={() => setOpen(false)} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-muted hover:text-ink">
              Cancel
            </button>
            <button type="submit" className="rounded-full bg-ink px-4 py-1.5 text-[13px] font-semibold text-white hover:opacity-85">
              Use it
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

// ---- On this page ----

function useActiveHeading(headings: Heading[]) {
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    setActive(headings[0]?.id ?? null);
    const onScroll = () => {
      let current: string | null = headings[0]?.id ?? null;
      for (const heading of headings) {
        const element = document.getElementById(heading.id);
        if (element && element.getBoundingClientRect().top < 140) current = heading.id;
      }
      // At the very bottom, the last heading is the one being read.
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4 && headings.length) current = headings[headings.length - 1]!.id;
      setActive(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [headings]);
  return active;
}

function Outline({ headings }: { headings: Heading[] }) {
  const active = useActiveHeading(headings);
  if (headings.length === 0) return null;
  return (
    <nav aria-label="On this page" className="text-[13px]">
      <p className="mb-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted/80">On this page</p>
      <ul className="quiet-scroll max-h-[calc(100dvh-12rem)] space-y-px overflow-y-auto border-l border-line">
        {headings.map((heading) => (
          <li key={heading.id}>
            <a
              href={`#${heading.id}`}
              aria-current={active === heading.id ? "location" : undefined}
              className={`-ml-px block border-l-2 py-1.5 leading-snug transition-colors ${heading.level === 3 ? "pl-7" : "pl-4"} ${
                active === heading.id ? "border-primary-ink font-medium text-ink" : "border-transparent text-muted hover:text-ink"
              }`}
            >
              {heading.text}
            </a>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        className="mt-5 inline-flex items-center gap-1.5 text-[12.5px] font-medium text-muted transition-colors hover:text-ink"
      >
        <ArrowUp size={13} aria-hidden="true" /> Back to top
      </button>
    </nav>
  );
}

function MobileOutline({ headings }: { headings: Heading[] }) {
  return (
    <details className="group mb-10 rounded-2xl border border-line bg-canvas/60 xl:hidden">
      <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-semibold text-ink [&::-webkit-details-marker]:hidden">
        On this page
        <ChevronDown size={16} className="text-muted transition-transform group-open:rotate-180" aria-hidden="true" />
      </summary>
      <ul className="space-y-px border-t border-line px-2 py-2 text-[14px]">
        {headings.map((heading) => (
          <li key={heading.id}>
            <a
              href={`#${heading.id}`}
              onClick={(event) => event.currentTarget.closest("details")?.removeAttribute("open")}
              className={`block rounded-lg py-1.5 text-ink/75 hover:bg-surface hover:text-ink ${heading.level === 3 ? "pl-7 pr-3" : "px-3"}`}
            >
              {heading.text}
            </a>
          </li>
        ))}
      </ul>
    </details>
  );
}

// ---- Search ----

function Highlight({ text, query }: { text: string; query: string }): ReactNode {
  const terms = searchTerms(query);
  if (terms.length === 0) return text;
  const pattern = new RegExp(`(${terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(pattern).map((part, index) =>
    index % 2 === 1 ? (
      <mark key={index} className="rounded-[3px] bg-primary/40 px-px text-ink">
        {part}
      </mark>
    ) : (
      part
    ),
  );
}

const SUGGESTIONS = ["build/connect", "build/webhooks", "guides/on-call", "run/inviting-your-team", "reference/agent-api/requests", "guides/calendar"];

function SearchDialog({ onClose, context }: { onClose: () => void; context: LinkContext }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const results: SearchResult[] = useMemo(() => search(query), [query]);
  const suggestions = useMemo(() => SUGGESTIONS.map((path) => pageByPath.get(path)).filter((page): page is DocPage => Boolean(page)), []);
  const count = query.trim() ? results.length : suggestions.length;

  useEffect(() => setSelected(0), [query]);
  useEffect(() => {
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = "";
    };
  }, []);
  useEffect(() => {
    list.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected]);

  const open = (index: number) => {
    if (query.trim()) {
      const result = results[index];
      if (!result) return;
      context.navigate(`${hrefOf(result.entry.page)}${result.entry.id ? `#${result.entry.id}` : ""}`);
    } else {
      const page = suggestions[index];
      if (!page) return;
      context.navigate(hrefOf(page));
    }
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[8vh] sm:px-6 sm:pt-[12vh]" role="dialog" aria-modal="true" aria-label="Search the docs">
      <button type="button" aria-label="Close search" onClick={onClose} className="docs-fade absolute inset-0 bg-ink/35 backdrop-blur-[3px]" />
      <div className="docs-pop relative flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-[0_32px_80px_-24px_rgb(11_13_18/0.45)]">
        <div className="flex items-center gap-3 border-b border-line px-5">
          <Search size={18} className="shrink-0 text-muted" aria-hidden="true" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setSelected((value) => Math.min(count - 1, value + 1));
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setSelected((value) => Math.max(0, value - 1));
              } else if (event.key === "Enter") {
                event.preventDefault();
                open(selected);
              } else if (event.key === "Escape") {
                onClose();
              }
            }}
            placeholder="Search guides, endpoints, settings…"
            aria-label="Search the docs"
            className="bare h-16 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-muted/70"
          />
          <button type="button" onClick={onClose} className="rounded-lg border border-line px-2 py-1 font-mono text-[10.5px] text-muted hover:text-ink">
            Esc
          </button>
        </div>

        <ul ref={list} className="quiet-scroll flex-1 overflow-y-auto p-2" role="listbox" aria-label="Results">
          {!query.trim() && (
            <>
              <li className="px-3 pb-1.5 pt-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted/80" role="presentation">
                Popular
              </li>
              {suggestions.map((page, index) => (
                <ResultRow key={page.path} index={index} selected={selected === index} onHover={setSelected} onOpen={open} icon={<FileText size={16} aria-hidden="true" />} title={page.title} trail={page.group} />
              ))}
            </>
          )}
          {query.trim() && results.length === 0 && (
            <li className="px-4 py-12 text-center text-sm text-muted">
              Nothing matches <span className="font-semibold text-ink">“{query}”</span>. Try fewer words, or a setting's name.
            </li>
          )}
          {query.trim() &&
            results.map((result, index) => (
              <ResultRow
                key={`${result.entry.page.path}#${result.entry.id ?? ""}`}
                index={index}
                selected={selected === index}
                onHover={setSelected}
                onOpen={open}
                icon={result.entry.heading ? <Hash size={16} aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
                title={<Highlight text={result.entry.heading ?? result.entry.page.title} query={query} />}
                trail={result.entry.heading ? `${result.entry.page.group} · ${result.entry.page.nav}` : result.entry.page.group}
                snippet={result.snippet ? <Highlight text={result.snippet} query={query} /> : null}
              />
            ))}
        </ul>

        <div className="hidden items-center gap-4 border-t border-line bg-canvas/60 px-5 py-2.5 text-[11.5px] text-muted sm:flex">
          <span className="flex items-center gap-1.5">
            <kbd className="rounded border border-line bg-surface px-1 font-mono">↑</kbd>
            <kbd className="rounded border border-line bg-surface px-1 font-mono">↓</kbd> to move
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="grid rounded border border-line bg-surface px-1">
              <CornerDownLeft size={11} aria-hidden="true" />
            </kbd>
            to open
          </span>
        </div>
      </div>
    </div>
  );
}

function ResultRow({
  index,
  selected,
  onHover,
  onOpen,
  icon,
  title,
  trail,
  snippet,
}: {
  index: number;
  selected: boolean;
  onHover: (index: number) => void;
  onOpen: (index: number) => void;
  icon: ReactNode;
  title: ReactNode;
  trail: string;
  snippet?: ReactNode;
}) {
  return (
    <li role="option" aria-selected={selected} data-index={index}>
      <button
        type="button"
        onMouseMove={() => onHover(index)}
        onClick={() => onOpen(index)}
        className={`flex w-full items-start gap-3 rounded-2xl px-3 py-3 text-left transition-colors ${selected ? "bg-primary-soft" : ""}`}
      >
        <span className={`mt-0.5 grid size-8 shrink-0 place-items-center rounded-xl ${selected ? "bg-surface text-primary-ink shadow-card" : "bg-canvas text-muted"}`}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[11.5px] font-medium text-muted">{trail}</span>
          <span className="block truncate text-[14.5px] font-semibold text-ink">{title}</span>
          {snippet && <span className="mt-0.5 line-clamp-2 block text-[13px] leading-relaxed text-muted">{snippet}</span>}
        </span>
        {selected && <CornerDownLeft size={15} className="mt-2.5 shrink-0 text-primary-ink" aria-hidden="true" />}
      </button>
    </li>
  );
}

function NotFound({ context, onSearch }: { context: LinkContext; onSearch: () => void }) {
  return (
    <div className="mx-auto max-w-lg py-20 text-center">
      <p className="font-mono text-[12px] uppercase tracking-[0.16em] text-primary-ink">Not found</p>
      <h1 className="mt-3 text-[2.25rem] font-semibold tracking-[-0.04em]">There is no page here</h1>
      <p className="mt-3 text-muted">It may have moved. Search for what you were after, or start from the beginning.</p>
      <div className="mt-8 flex flex-col items-center gap-3">
        <SearchTrigger onSearch={onSearch} wide />
        <DocLink href="/docs" context={context}>
          Back to the docs home
        </DocLink>
      </div>
    </div>
  );
}
