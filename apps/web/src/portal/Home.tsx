import { ArrowRight, ChevronRight, SendHorizontal, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";
import { AttachButton, AttachmentList, useUploads } from "../lib/attachments.tsx";
import { Switch } from "../lib/ui.tsx";
import { ArticleShelf, ArticleSuggestions } from "./Articles.tsx";
import { fileLabels, portalApi, type PortalMe, type RequestSummary } from "./portalApi.ts";
import { StatusPill } from "./StatusPill.tsx";
import { t } from "./strings.ts";

const fieldClass =
  "mt-2 w-full rounded-2xl border border-line bg-surface px-4 py-3 text-[15px] font-normal transition-colors placeholder:text-muted/70";
const eyebrow = "font-mono text-[11px] uppercase tracking-[0.14em]";

interface Props {
  me: PortalMe;
  onOpen: (reference: string) => void;
  onOpenArticle: (slug: string) => void;
  onContextUsed: () => void;
  onSessionExpired: () => void;
}

export function Home({ me, onOpen, onOpenArticle, onContextUsed, onSessionExpired }: Props) {
  const [requests, setRequests] = useState<RequestSummary[] | null>(null);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const uploads = useUploads(portalApi.upload);
  const labels = fileLabels();

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else setError(true);
    },
    [onSessionExpired],
  );

  const [emails, setEmails] = useState<boolean | null>(null);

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

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(false);
    try {
      const created = await portalApi.createRequest(subject.trim(), body.trim(), uploads.files.map((file) => file.id));
      onContextUsed();
      onOpen(created.reference);
    } catch (caught) {
      fail(caught);
      setSending(false);
    }
  }

  const waiting = requests?.filter((request) => request.customer_status === "needs_your_reply") ?? [];
  const firstName = me.name?.split(" ")[0];

  return (
    <>
      <section className="rounded-[2rem] bg-stage px-6 py-10 sm:px-10 sm:py-14">
        <p className={`${eyebrow} text-muted`}>
          {me.workspace.name} / {t("brand.helpCenter")}
        </p>
        <h1 className="mt-4 max-w-2xl text-4xl font-medium leading-[1.05] tracking-[-0.04em] sm:text-5xl">
          {me.workspace.brand.greeting ?? (firstName ? t("home.greeting", { name: firstName }) : t("home.title"))}
        </h1>

        {waiting.length > 0 && (
          <div className="mt-8 space-y-2">
            {waiting.map((request) => (
              <button
                key={request.reference}
                onClick={() => onOpen(request.reference)}
                className="flex w-full items-center gap-4 rounded-2xl bg-primary px-5 py-4 text-left text-on-primary transition-colors hover:bg-primary-hover"
              >
                <span className="min-w-0 flex-1">
                  <span className={`${eyebrow} block opacity-70`}>{t("home.needsReply")}</span>
                  <span className="mt-1 block truncate text-base font-semibold tracking-tight">{request.subject}</span>
                  {request.latest_message && <span className="mt-0.5 block truncate opacity-80">{request.latest_message}</span>}
                </span>
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-on-primary text-primary">
                  <ArrowRight size={17} aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
        )}
      </section>

      <ArticleShelf onOpen={onOpenArticle} />

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <section className="min-w-0 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8">
          <h2 className="text-2xl font-medium tracking-tight">{t("home.start.title")}</h2>

          {me.pending_context && (
            <div className="mt-5 rounded-2xl border border-line bg-canvas p-5">
              <p className={`${eyebrow} text-muted`}>{t("home.start.included")}</p>
              <dl className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-2">
                {me.pending_context.fields.map((field) => (
                  <div key={field.key}>
                    <dt className="text-xs text-muted">{field.label}</dt>
                    <dd className="mt-0.5 font-mono text-[13px] font-medium">{String(field.value)}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-4 flex items-start gap-1.5 text-xs font-medium text-primary-ink">
                <ShieldCheck size={14} className="mt-px shrink-0" aria-hidden="true" />
                {t("home.start.verified", { app: me.workspace.name })}
              </p>
            </div>
          )}

          <form onSubmit={submit} className="mt-6">
            <label className="block font-medium">
              {t("home.start.subject")}
              <input
                className={`${fieldClass} h-12 py-0`}
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                placeholder={t("home.start.subjectPlaceholder")}
                maxLength={300}
                required
              />
            </label>
            <ArticleSuggestions text={subject} />
            <label className="mt-5 block font-medium">
              {t("home.start.body")}
              <textarea
                className={`${fieldClass} resize-y leading-relaxed`}
                rows={6}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                placeholder={t("home.start.bodyPlaceholder")}
                required
              />
            </label>
            <AttachmentList attachments={uploads.files} labels={labels} getLink={portalApi.attachmentLink} onRemove={uploads.remove} />
            {uploads.error !== null && (
              <p role="alert" className="mt-2 text-xs text-danger">
                {uploads.error || labels.failed}
              </p>
            )}
            {error && (
              <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
                {t("common.error")}
              </p>
            )}
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <AttachButton labels={labels} uploading={uploads.uploading} onPick={(files) => void uploads.add(files)} />
              <button
                type="submit"
                disabled={sending || !subject.trim() || !body.trim()}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-[15px] font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50"
              >
                {sending ? t("home.start.sending") : t("home.start.submit")}
                <SendHorizontal size={16} aria-hidden="true" />
              </button>
            </div>
          </form>
        </section>

        <section className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 px-1">
            <h2 className="text-2xl font-medium tracking-tight">{t("home.requests.title")}</h2>
            {requests && requests.length > 0 && <span className="text-xs tabular-nums text-muted">{requests.length}</span>}
          </div>
          {requests === null && <p className="mt-4 px-1 text-muted">{t("common.loading")}</p>}
          {requests?.length === 0 && (
            <p className="mt-4 rounded-2xl border border-dashed border-line-strong px-5 py-10 text-center text-muted">
              {t("home.requests.empty")}
            </p>
          )}
          <ul className="mt-4 space-y-2 empty:hidden">
            {requests?.map((request) => (
              <li key={request.reference}>
                <button
                  onClick={() => onOpen(request.reference)}
                  aria-label={t("home.requests.open", { reference: request.reference })}
                  className="group flex w-full items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-card"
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
      </div>
    </>
  );
}
