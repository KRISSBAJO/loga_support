import { employeePortal } from "./desk.ts";
import { RequestProgress } from "./EmployeeHome.tsx";
import { ArrowLeft, SendHorizontal } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../lib/api.ts";
import { clockTime } from "../lib/time.ts";
import { AttachButton, AttachmentList, useUploads } from "../lib/attachments.tsx";
import { Avatar, pillButton } from "../lib/ui.tsx";
import { fileLabels, portalApi, type RequestDetail } from "./portalApi.ts";
import { StatusPill } from "./StatusPill.tsx";
import { RatingCard } from "./Rating.tsx";
import { t } from "./strings.ts";

/** Until live push reaches the portal, a reply from the team shows within this time. */
const REFRESH_MS = 10_000;

interface Props {
  reference: string;
  onBack: () => void;
  onSessionExpired: () => void;
}

export function RequestView({ reference, onBack, onSessionExpired }: Props) {
  const [request, setRequest] = useState<RequestDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const uploads = useUploads(portalApi.upload);
  const labels = fileLabels();

  const load = useCallback(async () => {
    try {
      setRequest(await portalApi.request(reference));
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else if (caught instanceof ApiError && caught.status === 404) setMissing(true);
      else setError(true);
    }
  }, [reference, onSessionExpired]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!draft.trim()) return;
    setSending(true);
    setError(false);
    try {
      await portalApi.reply(reference, draft.trim(), uploads.files.map((file) => file.id));
      setDraft("");
      uploads.clear();
      await load();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else setError(true);
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <button onClick={onBack} className={pillButton}>
        <ArrowLeft size={15} aria-hidden="true" />
        {t("request.back")}
      </button>

      {missing && <p className="mt-8 text-muted">{t("request.notFound")}</p>}
      {!request && !missing && <p className="mt-8 text-muted">{t("common.loading")}</p>}

      {request && (
        <>
          <header className="mt-6 rounded-[2rem] bg-stage px-6 py-8 sm:px-9 sm:py-10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="font-mono text-xs text-muted">{request.reference}</p>
              <StatusPill status={request.customer_status} />
            </div>
            <h1 className="mt-4 text-3xl font-medium leading-[1.1] tracking-[-0.035em] sm:text-4xl">{request.subject}</h1>
            {employeePortal && <RequestProgress reference={reference} />}
          </header>

          {request.incident && (
            <div className={`mt-4 rounded-2xl px-5 py-4 ${request.incident.status === "resolved" ? "bg-verified-soft" : "bg-note"}`} role="status">
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{t("incident.label")}</p>
              <p className="mt-1 text-base font-semibold tracking-tight">{request.incident.title}</p>
              <p className="mt-1 leading-relaxed">
                {t(`incident.${request.incident.status}`)} {request.incident.status !== "resolved" && t("incident.note")}
              </p>
            </div>
          )}

          <ol className="mt-8 space-y-5">
            {request.messages.map((message) => {
              const mine = message.from === "you";
              const author = mine ? t("request.you") : (message.author_name ?? t("request.team"));
              return (
                <li key={message.id} className={`flex items-start gap-3 ${mine ? "flex-row-reverse" : ""}`}>
                  {!mine && <Avatar name={message.author_name ?? t("request.team")} tone="ink" />}
                  <div
                    className={`min-w-0 max-w-[34rem] rounded-2xl px-5 py-4 ${
                      mine ? "bg-primary-soft" : "border border-line bg-surface shadow-card"
                    }`}
                  >
                    <p className="mb-1.5 flex items-baseline justify-between gap-6 text-xs text-muted">
                      <span className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                        {author}
                        {message.ai && <span className="rounded-full bg-primary-soft px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-primary-ink">{t("request.ai")}</span>}
                      </span>
                      <time dateTime={message.created_at} className="tabular-nums">
                        {clockTime(message.created_at)}
                      </time>
                    </p>
                    {message.redacted ? (
                      <p className="italic text-muted">{t("request.redacted")}</p>
                    ) : (
                      <p className="whitespace-pre-wrap text-[15px] leading-relaxed">{message.body}</p>
                    )}
                    <AttachmentList attachments={message.attachments} labels={labels} getLink={portalApi.attachmentLink} />
                  </div>
                </li>
              );
            })}
          </ol>

          {request.rating && (
            <div className="mt-8">
              <RatingCard rating={request.rating} save={(input) => portalApi.rateRequest(reference, input)} />
            </div>
          )}

          {request.can_reply ? (
            <form onSubmit={send} className="mt-8">
              {request.reply_reopens && <p className="mb-3 px-1 text-muted">{t("request.reply.reopens")}</p>}
              <div className="rounded-2xl border border-line-strong bg-surface shadow-card transition-colors focus-within:border-ink">
                <textarea
                  aria-label={t("request.reply.label")}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  rows={4}
                  placeholder={t("request.reply.placeholder")}
                  className="bare block min-h-24 w-full resize-y bg-transparent px-5 py-4 text-[15px] leading-relaxed outline-none placeholder:text-muted"
                />
                {(uploads.files.length > 0 || uploads.error !== null) && (
                  <div className="px-5 pb-2">
                    <AttachmentList attachments={uploads.files} labels={labels} getLink={portalApi.attachmentLink} onRemove={uploads.remove} />
                    {uploads.error !== null && (
                      <p role="alert" className="mt-2 text-xs text-danger">
                        {uploads.error || labels.failed}
                      </p>
                    )}
                  </div>
                )}
                <div className="flex items-center justify-between gap-3 px-3 pb-3">
                  <AttachButton labels={labels} uploading={uploads.uploading} onPick={(files) => void uploads.add(files)} />
                  <button
                    type="submit"
                    disabled={sending || !draft.trim()}
                    className="inline-flex h-10 items-center gap-2 rounded-full bg-primary px-5 font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50"
                  >
                    {t("request.reply.submit")}
                    <SendHorizontal size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {error && (
                <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
                  {t("common.error")}
                </p>
              )}
            </form>
          ) : (
            <p className="mt-8 rounded-2xl bg-canvas px-5 py-4 leading-relaxed text-muted">{t("request.closed")}</p>
          )}
        </>
      )}
    </div>
  );
}
