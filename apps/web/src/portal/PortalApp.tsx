import { LogOut, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, type Brand } from "../lib/api.ts";
import { applyBrand } from "../lib/brandColor.ts";
import { BRAND_NAME } from "../lib/brand.tsx";
import { Avatar, IconButton, initialsOf } from "../lib/ui.tsx";
import { ArticleView } from "./Articles.tsx";
import { allowedHere, closeWidget, embedded } from "./embed.ts";
import { employeePortal } from "./desk.ts";
import { EmployeeHome } from "./EmployeeHome.tsx";
import { Home } from "./Home.tsx";
import { NewRequest } from "./NewRequest.tsx";
import { portalApi, type PortalMe } from "./portalApi.ts";
import { RequestView } from "./RequestView.tsx";
import { RatePage } from "./Rating.tsx";
import { SignIn } from "./SignIn.tsx";
import { t, type StringKey } from "./strings.ts";

// The customer help center. Served on <workspace>.<portal domain>.

type State =
  | { status: "loading" }
  | { status: "not_found" }
  | { status: "not_allowed" }
  | { status: "signed_out"; workspaceName: string; brand: Brand; notice: StringKey | null }
  | { status: "signed_in"; me: PortalMe };

/** Only same-site paths: a link must not be able to send the customer elsewhere after sign-in. */
function safeNext(next: string | null): string {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

// Tokens arrive in the URL fragment and are usable once, so the exchange must
// run exactly once per page load, whatever React does with effects.
let boot: Promise<{ state: State; path: string }> | null = null;

async function start(): Promise<{ state: State; path: string }> {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const identity = fragment.get("identity");
  const loginToken = fragment.get("token");
  let path = window.location.pathname;
  let notice: StringKey | null = null;

  // Inside another site's page: is that site one the workspace lets show its help center?
  // Asked before any token is used, so a page that is not allowed gets nothing at all.
  if (embedded) {
    const info = await portalApi.info().catch(() => null);
    if (info && !allowedHere(info.widget_sites)) return { state: { status: "not_allowed" }, path };
  }

  if (identity || loginToken) {
    // Take the token out of the address bar and history before anything else.
    window.history.replaceState(null, "", window.location.pathname);
    try {
      await portalApi.createSession(identity ? { identity_token: identity } : { login_token: loginToken! });
      path = identity ? "/" : safeNext(fragment.get("next"));
    } catch {
      notice = identity ? "signIn.invalid" : "signIn.expired";
      path = "/";
    }
    window.history.replaceState(null, "", path);
  }

  // The public demo's "see what your customers see" link: come in as its sample customer.
  if (new URLSearchParams(window.location.search).has("demo")) {
    window.history.replaceState(null, "", window.location.pathname);
    await portalApi.enterDemo().catch(() => undefined);
  }

  try {
    const me = await portalApi.me();
    // Sent here by the company's app with details for a request: open the form, where those details are shown.
    if (identity && notice === null && me.pending_context && !employeePortal) {
      path = "/new";
      window.history.replaceState(null, "", path);
    }
    return { state: { status: "signed_in", me }, path };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 401) {
      if (error instanceof ApiError && error.status === 404) return { state: { status: "not_found" }, path };
      throw error;
    }
  }
  try {
    const info = await portalApi.info();
    return { state: { status: "signed_out", workspaceName: info.workspace.name, brand: info.workspace.brand, notice }, path };
  } catch {
    return { state: { status: "not_found" }, path };
  }
}

/** The rating page from an email needs no sign-in, so it stands apart from the rest. */
const ratePage = window.location.pathname === "/rate";

export function PortalApp() {
  return ratePage ? <RatePage /> : <HelpCenter />;
}

function HelpCenter() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [path, setPath] = useState(window.location.pathname);

  useEffect(() => {
    boot ??= start();
    void boot.then((result) => {
      setState(result.state);
      setPath(result.path);
    });
    const onPop = () => setPath(window.location.pathname);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // The help center wears the workspace's own colour.
  const brandColor = state.status === "signed_in" ? state.me.workspace.brand.color : state.status === "signed_out" ? state.brand.color : null;
  useEffect(() => applyBrand(brandColor), [brandColor]);

  const go = useCallback((to: string) => {
    window.history.pushState(null, "", to);
    setPath(to);
    window.scrollTo(0, 0);
  }, []);

  const sessionExpired = useCallback(async () => {
    const info = await portalApi.info();
    setState({ status: "signed_out", workspaceName: info.workspace.name, brand: info.workspace.brand, notice: null });
  }, []);

  if (state.status === "loading") return <Centered>{t("common.loading")}</Centered>;
  if (state.status === "not_found") return <Centered>{t("portal.notFound")}</Centered>;
  if (state.status === "not_allowed") return <Centered>{t("widget.notAllowed")}</Centered>;

  const workspaceName = state.status === "signed_in" ? state.me.workspace.name : state.workspaceName;
  const brand = state.status === "signed_in" ? state.me.workspace.brand : state.brand;
  const reference = /^\/requests\/([A-Z0-9-]+)$/.exec(path)?.[1];
  const articleSlug = /^\/articles\/([a-z0-9-]+)$/.exec(path)?.[1];

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <header className={`mx-auto flex w-full max-w-5xl items-center justify-between gap-3 px-5 ${embedded ? "py-3.5" : "py-5"}`}>
        <button onClick={() => go("/")} className="flex min-w-0 items-center gap-3 text-left">
          {brand.logo_url ? (
            <img src={brand.logo_url} alt="" className="h-10 w-auto max-w-36 shrink-0 rounded-lg object-contain" />
          ) : (
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-sm font-semibold tracking-tight text-white">
              {initialsOf(workspaceName)}
            </span>
          )}
          <span className="min-w-0">
            <span className="block truncate text-[15px] font-semibold leading-tight tracking-tight">{workspaceName}</span>
            <span className="mt-0.5 block text-xs text-muted">{t("brand.helpCenter")}</span>
          </span>
        </button>
        {state.status === "signed_in" && (
          <div className="flex shrink-0 items-center gap-1 rounded-full border border-line py-1 pl-1 pr-1.5 text-sm">
            <Avatar name={state.me.name ?? state.me.email} size="sm" tone="primary" />
            <span className="hidden max-w-48 truncate px-2 font-medium sm:block">{state.me.name ?? state.me.email}</span>
            <IconButton
              label={t("common.signOut")}
              onClick={() => void portalApi.signOut().then(sessionExpired)}
              className="size-7 text-muted hover:bg-ink/5 hover:text-ink"
            >
              <LogOut size={14} />
            </IconButton>
          </div>
        )}
        {embedded && (
          <IconButton label={t("widget.close")} onClick={closeWidget} className="size-9 text-muted hover:bg-ink/5 hover:text-ink">
            <X size={18} />
          </IconButton>
        )}
      </header>

      <main className={`mx-auto w-full max-w-5xl flex-1 px-5 pt-2 text-sm ${embedded ? "pb-8" : "pb-16"}`}>
        {state.status === "signed_out" ? (
          <SignIn workspaceName={state.workspaceName} notice={state.notice} />
        ) : reference ? (
          <RequestView reference={reference} onBack={() => go("/")} onSessionExpired={sessionExpired} />
        ) : articleSlug ? (
          <ArticleView slug={articleSlug} onBack={() => go("/")} onSessionExpired={sessionExpired} />
        ) : path === "/new" && !employeePortal ? (
          <NewRequest
            me={state.me}
            onBack={() => go("/")}
            onSent={(ref) => go(`/requests/${ref}`)}
            onContextUsed={() => setState({ status: "signed_in", me: { ...state.me, pending_context: null } })}
            onSessionExpired={sessionExpired}
          />
        ) : employeePortal ? (
          <EmployeeHome
            me={state.me}
            onOpen={(ref) => go(`/requests/${ref}`)}
            onOpenArticle={(slug) => go(`/articles/${slug}`)}
            onSessionExpired={sessionExpired}
          />
        ) : (
          <Home
            me={state.me}
            onOpen={(ref) => go(`/requests/${ref}`)}
            onOpenArticle={(slug) => go(`/articles/${slug}`)}
            onStart={() => go("/new")}
            onSessionExpired={sessionExpired}
          />
        )}
      </main>

      <footer className="pb-8 text-center font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
        {t("brand.poweredBy", { brand: BRAND_NAME })}
      </footer>
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="grid h-full place-items-center text-sm text-muted">{children}</div>;
}
