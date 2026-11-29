import { ArrowLeft, SendHorizontal, ShieldCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ApiError } from "../lib/api.ts";
import { AttachButton, AttachmentList, useUploads } from "../lib/attachments.tsx";
import { ArticleSuggestions } from "./Articles.tsx";
import { fileLabels, portalApi, type PortalMe } from "./portalApi.ts";
import { t } from "./strings.ts";

// Starting a request: its own page, opened from the home page's button, so
// the form is only on screen while someone is using it.

const fieldClass =
  "mt-2 w-full rounded-2xl border border-line bg-surface px-4 py-3 text-[15px] font-normal transition-colors placeholder:text-muted/70";
const eyebrow = "font-mono text-[11px] uppercase tracking-[0.14em]";

interface Props {
  me: PortalMe;
  onBack: () => void;
  /** The request was sent: show it. */
  onSent: (reference: string) => void;
  onContextUsed: () => void;
  onSessionExpired: () => void;
}

export function NewRequest({ me, onBack, onSent, onContextUsed, onSessionExpired }: Props) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(false);
  const uploads = useUploads(portalApi.upload);
  const labels = fileLabels();

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(false);
    try {
      const created = await portalApi.createRequest(subject.trim(), body.trim(), uploads.files.map((file) => file.id));
      onContextUsed();
      onSent(created.reference);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else setError(true);
      setSending(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <button
        onClick={onBack}
        className="inline-flex h-9 items-center gap-2 rounded-full border border-line-strong bg-surface px-4 text-sm font-medium transition-colors hover:bg-canvas"
      >
        <ArrowLeft size={15} aria-hidden="true" />
        {t("new.back")}
      </button>

      <section className="mt-6 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-10">
        <h1 className="text-3xl font-medium leading-tight tracking-[-0.03em] sm:text-4xl">{t("home.start.title")}</h1>
        <p className="mt-2 text-muted">{t("new.hint")}</p>

        {me.pending_context && (
          <div className="mt-6 rounded-2xl border border-line bg-canvas p-5">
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
              autoFocus
            />
          </label>
          <ArticleSuggestions text={subject} />
          <label className="mt-5 block font-medium">
            {t("home.start.body")}
            <textarea
              className={`${fieldClass} resize-y leading-relaxed`}
              rows={7}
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
    </div>
  );
}
