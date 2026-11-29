import { ArrowRight, ChevronRight, Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";
import { Switch } from "../lib/ui.tsx";
import { ArticleShelf } from "./Articles.tsx";
import { portalApi, type PortalMe, type RequestSummary } from "./portalApi.ts";
import { StatusPill } from "./StatusPill.tsx";
import { t } from "./strings.ts";

// The help center's home: what needs the customer's attention, a way to find
// an answer, their requests, and one button to start a new one. The form
// itself is on its own page (NewRequest.tsx).

const eyebrow = "font-mono text-[11px] uppercase tracking-[0.14em]";

interface Props {
  me: PortalMe;
  onOpen: (reference: string) => void;
  onOpenArticle: (slug: string) => void;
  onStart: () => void;
  onSessionExpired: () => void;
}

/** A request waiting for the customer's answer: a quiet white card with one accent, not a block of colour. */
export function NeedsReply({ request, onOpen }: { request: { reference: string; subject: string; latest_message?: string | null }; onOpen: (reference: string) => void }) {
  return (
    <button
      onClick={() => onOpen(request.reference)}
      className="group flex w-full items-center gap-4 rounded-2xl border border-line bg-surface py-4 pl-5 pr-4 text-left shadow-card transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-lift"
    >
      <span className="h-10 w-1 shrink-0 rounded-full bg-primary" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className={`${eyebrow} block text-primary-ink`}>{t("home.needsReply")}</span>
        <span className="mt-1 block truncate text-base font-semibold tracking-tight">{request.subject}</span>
        {request.latest_message && <span className="mt-0.5 block truncate text-muted">{request.latest_message}</span>}
      </span>
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-primary-soft text-primary-ink transition-colors group-hover:bg-primary group-hover:text-on-primary">
        <ArrowRight size={17} aria-hidden="true" />
      </span>
    </button>
  );
}

export function Home({ me, onOpen, onOpenArticle, onStart, onSessionExpired }: Props) {
  const [requests, setRequests] = useState<RequestSummary[] | null>(null);
  const [emails, setEmails] = useState<boolean | null>(null);
  const [error, setError] = useState(false);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else setError(true);
    },
    [onSessionExpired],
  );

  useEffect(() => {
    portalApi.requests().then((result) => setRequests(result.requests), fail);
    portalApi.preferences().then((result) => setEmails(result.email_notifications), fail);
  }, [fail]);

  function changeEmails(wanted: boolean) {
    setEmails(wanted);
    portalApi.savePreferences(wanted).catch((caught: unknown) => {
      setEmails(!wanted);
      fail(caught);
    });
  }

  const waiting = requests?.filter((request) => request.customer_status === "needs_your_reply") ?? [];
  const firstName = me.name?.split(" ")[0];
  const startButton =
    "inline-flex h-12 items-center gap-2 rounded-full bg-primary px-6 text-[15px] font-semibold text-on-primary transition-colors hover:bg-primary-hover";

  return (
    <>
      <section className="rounded-[2rem] bg-stage px-6 py-10 sm:px-10 sm:py-14">
        <p className={`${eyebrow} text-muted`}>
          {me.workspace.name} / {t("brand.helpCenter")}
        </p>
        <h1 className="mt-4 max-w-2xl text-4xl font-medium leading-[1.05] tracking-[-0.04em] sm:text-5xl">
          {me.workspace.brand.greeting ?? (firstName ? t("home.greeting", { name: firstName }) : t("home.title"))}
        </h1>
        <button onClick={onStart} className={`${startButton} mt-8`}>
          <Plus size={18} aria-hidden="true" />
          {t("home.start.title")}
        </button>

        {waiting.length > 0 && (
          <div className="mt-8 space-y-2">
            {waiting.map((request) => (
              <NeedsReply key={request.reference} request={request} onOpen={onOpen} />
            ))}
          </div>
        )}
      </section>

      <ArticleShelf onOpen={onOpenArticle} />

      <section className="mt-8">
        <div className="flex items-baseline justify-between gap-3 px-1">
          <h2 className="text-2xl font-medium tracking-tight">{t("home.requests.title")}</h2>
          {requests && requests.length > 0 && <span className="text-xs tabular-nums text-muted">{requests.length}</span>}
        </div>
        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
            {t("common.error")}
          </p>
        )}
        {requests === null && !error && <p className="mt-4 px-1 text-muted">{t("common.loading")}</p>}
        {requests?.length === 0 && (
          <p className="mt-4 rounded-2xl border border-dashed border-line-strong px-5 py-10 text-center text-muted">{t("home.requests.empty")}</p>
        )}
        <ul className="mt-4 grid gap-2 empty:hidden sm:grid-cols-2">
          {requests?.map((request) => (
            <li key={request.reference} className="min-w-0">
              <button
                onClick={() => onOpen(request.reference)}
                aria-label={t("home.requests.open", { reference: request.reference })}
                className="group flex h-full w-full items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-card"
              >
                <span className="min-w-0 flex-1">
                  <StatusPill status={request.customer_status} />
                  <span className="mt-2 block text-[15px] font-semibold leading-snug tracking-tight">{request.subject}</span>
                  {request.latest_message && <span className="mt-0.5 block truncate text-muted">{request.latest_message}</span>}
                  <span className="mt-2 block text-xs text-muted">
                    <span className="font-mono">{request.reference}</span> · {t("home.requests.updated", { when: timeAgo(request.updated_at) })}
                  </span>
                </span>
                <ChevronRight size={18} className="shrink-0 text-line-strong transition-colors group-hover:text-ink" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>

        {emails !== null && (
          <div className="mt-4 flex items-start justify-between gap-4 rounded-2xl bg-canvas p-4">
            <div className="min-w-0">
              <p className="font-medium">{t("home.emails.label")}</p>
              {!emails && <p className="mt-1 leading-relaxed text-muted">{t("home.emails.off")}</p>}
            </div>
            <Switch checked={emails} label={t("home.emails.label")} onChange={changeEmails} />
          </div>
        )}
      </section>
    </>
  );
}
