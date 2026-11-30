import { ArrowLeft, ArrowRight, BriefcaseBusiness, Check, ChevronRight, Lock, SendHorizontal, Stamp, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../lib/api.ts";
import { AttachButton, AttachmentList, useUploads } from "../lib/attachments.tsx";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { Switch } from "../lib/ui.tsx";
import { ArticleShelf } from "./Articles.tsx";
import { NeedsReply } from "./Home.tsx";
import { fileLabels, portalApi, type ApprovalSummary, type CatalogService, type Delegation, type PortalMe, type RequestSummary } from "./portalApi.ts";
import { StatusPill } from "./StatusPill.tsx";
import { t } from "./strings.ts";

// The employee portal's front page: decisions waiting on this person, the
// things they can ask for, and the requests they have made.

const fieldClass =
  "mt-2 w-full rounded-2xl border border-line bg-surface px-4 py-3 text-[15px] font-normal transition-colors placeholder:text-muted/70";
const eyebrow = "font-mono text-[11px] uppercase tracking-[0.14em]";

interface Props {
  me: PortalMe;
  onOpen: (reference: string) => void;
  onOpenArticle: (slug: string) => void;
  onSessionExpired: () => void;
}

export function EmployeeHome({ me, onOpen, onOpenArticle, onSessionExpired }: Props) {
  const [services, setServices] = useState<CatalogService[] | null>(null);
  const [requests, setRequests] = useState<RequestSummary[] | null>(null);
  const [approvals, setApprovals] = useState<ApprovalSummary[]>([]);
  const [emails, setEmails] = useState<boolean | null>(null);
  const [chosen, setChosen] = useState<CatalogService | null>(null);
  const [delegation, setDelegation] = useState<Delegation | null>(null);
  const [away, setAway] = useState(false);

  const fail = useCallback(
    (caught: unknown) => {
      if (caught instanceof ApiError && caught.status === 401) onSessionExpired();
      else toast.error(caught instanceof ApiError && caught.message ? caught.message : t("common.error"));
    },
    [onSessionExpired],
  );

  const loadApprovals = useCallback(() => portalApi.approvals().then((result) => setApprovals(result.approvals), fail), [fail]);
  useEffect(() => {
    portalApi.services().then((result) => setServices(result.services), fail);
    portalApi.requests().then((result) => setRequests(result.requests), fail);
    portalApi.preferences().then((result) => setEmails(result.email_notifications), fail);
    portalApi.delegation().then(setDelegation, () => undefined);
    void loadApprovals();
  }, [fail, loadApprovals]);

  function changeEmails(wanted: boolean) {
    setEmails(wanted);
    portalApi.savePreferences(wanted).catch((caught: unknown) => {
      setEmails(!wanted);
      fail(caught);
    });
  }

  if (away && delegation) {
    return (
      <AwayPage
        delegation={delegation}
        onBack={() => setAway(false)}
        onError={fail}
        onSaved={(next) => {
          setDelegation(next);
          setAway(false);
          void loadApprovals();
        }}
      />
    );
  }

  const waiting = requests?.filter((request) => request.customer_status === "needs_your_reply") ?? [];
  const firstName = me.name?.split(" ")[0];
  const groups = [
    { kind: "service" as const, title: t("emp.services"), icon: BriefcaseBusiness },
    { kind: "problem" as const, title: t("emp.problems"), icon: Wrench },
  ];

  return (
    <>
      <section className="rounded-[2rem] bg-stage px-6 py-10 sm:px-10 sm:py-14">
        <p className={`${eyebrow} text-muted`}>
          {me.workspace.name} / {t("brand.helpCenter")}
        </p>
        <h1 className="mt-4 max-w-2xl text-4xl font-medium leading-[1.05] tracking-[-0.04em] sm:text-5xl">
          {me.workspace.brand.greeting ?? (firstName ? t("emp.greeting", { name: firstName }) : t("emp.title"))}
        </h1>

        {waiting.length > 0 && (
          <div className="mt-8 space-y-2">
            {waiting.map((request) => (
              <NeedsReply key={request.reference} request={request} onOpen={onOpen} />
            ))}
          </div>
        )}
      </section>

      <ArticleShelf onOpen={onOpenArticle} />

      {approvals.length > 0 && (
        <section className="mt-6 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8">
          <div className="flex items-center gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-note text-note-ink">
              <Stamp size={18} aria-hidden="true" />
            </span>
            <div>
              <h2 className="text-2xl font-medium tracking-tight">{t("emp.approvals.title")}</h2>
              <p className="text-muted">{t("emp.approvals.hint")}</p>
            </div>
          </div>
          <ul className="mt-5 grid gap-3 lg:grid-cols-2">
            {approvals.map((approval) => (
              <ApprovalCard key={approval.id} approval={approval} onDecided={loadApprovals} onError={fail} />
            ))}
          </ul>
        </section>
      )}

      <div className="mt-6 grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <section className="min-w-0 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8">
          {chosen ? (
            <ServiceForm service={chosen} onBack={() => setChosen(null)} onSent={onOpen} onError={fail} />
          ) : (
            <>
              {services === null && <p className="text-muted">{t("common.loading")}</p>}
              {services?.length === 0 && <p className="py-8 text-center text-muted">{t("emp.none")}</p>}
              <div className="space-y-8">
                {groups.map((group) => {
                  const listed = services?.filter((service) => service.kind === group.kind) ?? [];
                  if (listed.length === 0) return null;
                  return (
                    <div key={group.kind}>
                      <h2 className="text-2xl font-medium tracking-tight">{group.title}</h2>
                      <ul className="mt-4 space-y-2">
                        {listed.map((service) => (
                          <li key={service.id}>
                            <button
                              onClick={() => setChosen(service)}
                              className="group flex w-full items-center gap-4 rounded-2xl border border-line bg-surface p-4 text-left transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-card"
                            >
                              <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-stage">
                                {service.confidential ? <Lock size={18} aria-hidden="true" /> : <group.icon size={18} aria-hidden="true" />}
                              </span>
                              <span className="min-w-0 flex-1">
                                <span className="block text-[15px] font-semibold leading-snug tracking-tight">{service.name}</span>
                                {service.description && <span className="mt-0.5 block leading-relaxed text-muted">{service.description}</span>}
                                {(service.requires_approval || service.confidential) && (
                                  <span className="mt-2 flex flex-wrap gap-1.5">
                                    {service.requires_approval && (
                                      <span className="rounded-full bg-note px-2 py-0.5 text-[11px] font-semibold text-note-ink">{t("emp.needsApproval")}</span>
                                    )}
                                    {service.confidential && (
                                      <span className="rounded-full bg-ink px-2 py-0.5 text-[11px] font-semibold text-white">{t("emp.confidential")}</span>
                                    )}
                                  </span>
                                )}
                              </span>
                              <ChevronRight size={18} className="shrink-0 text-line-strong transition-colors group-hover:text-ink" aria-hidden="true" />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>

        <section className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 px-1">
            <h2 className="text-2xl font-medium tracking-tight">{t("home.requests.title")}</h2>
            {requests && requests.length > 0 && <span className="text-xs tabular-nums text-muted">{requests.length}</span>}
          </div>
          {requests === null && <p className="mt-4 px-1 text-muted">{t("common.loading")}</p>}
          {requests?.length === 0 && (
            <p className="mt-4 rounded-2xl border border-dashed border-line-strong px-5 py-10 text-center text-muted">{t("home.requests.empty")}</p>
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
          {delegation && (
            <div className="mt-3 flex items-start justify-between gap-4 rounded-2xl bg-canvas p-4">
              <div className="min-w-0">
                <p className="font-medium">{t("emp.away.label")}</p>
                <p className="mt-1 leading-relaxed text-muted">
                  {delegation.delegate && delegation.until
                    ? t("emp.away.set", { name: delegation.delegate.name ?? "—", day: longDay(delegation.until) })
                    : t("emp.away.none")}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAway(true)}
                className="inline-flex h-9 shrink-0 items-center rounded-full border border-line-strong bg-surface px-4 text-sm font-medium transition-colors hover:bg-canvas"
              >
                {delegation.delegate ? t("emp.away.change") : t("emp.away.open")}
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

/** One request waiting for this person's yes or no. They see who, what and the answers: nothing else. */
const longDay = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "long" });

/** Handing approvals to a colleague for a while. A page of its own, with a way back. */
function AwayPage(props: { delegation: Delegation; onBack: () => void; onSaved: (next: Delegation) => void; onError: (caught: unknown) => void }) {
  const { delegation } = props;
  const today = new Date().toISOString().slice(0, 10);
  const [who, setWho] = useState(delegation.delegate?.id ?? "");
  const [until, setUntil] = useState(delegation.until ?? today);
  const [busy, setBusy] = useState(false);

  function save(delegateId: string | null) {
    setBusy(true);
    portalApi.setDelegation(delegateId, delegateId ? until : null).then(
      (next) => {
        toast.success(
          next.delegate && next.until ? t("emp.away.saved", { name: next.delegate.name ?? "—", day: longDay(next.until) }) : t("emp.away.tookBack"),
        );
        props.onSaved(next);
      },
      (caught: unknown) => {
        setBusy(false);
        props.onError(caught);
      },
    );
  }

  return (
    <section className="mx-auto max-w-xl rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8">
      <button type="button" onClick={props.onBack} className="-ml-1 inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} aria-hidden="true" />
        {t("emp.away.back")}
      </button>
      <h1 className="mt-4 text-3xl font-medium tracking-tight">{t("emp.away.title")}</h1>
      <p className="mt-2 leading-relaxed text-muted">{t("emp.away.hint")}</p>
      <form
        className="mt-6"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          save(who);
        }}
      >
        <label className="block font-medium">
          {t("emp.away.who")}
          <select className={fieldClass} value={who} onChange={(event) => setWho(event.target.value)} required>
            <option value="">{t("emp.away.choose")}</option>
            {delegation.people.map((person) => (
              <option key={person.id} value={person.id}>
                {person.name ?? "—"}
              </option>
            ))}
          </select>
        </label>
        <label className="mt-5 block font-medium">
          {t("emp.away.until")}
          <input type="date" className={fieldClass} value={until} min={today} onChange={(event) => setUntil(event.target.value)} required />
        </label>
        <div className="mt-6 flex flex-wrap gap-2">
          <button
            type="submit"
            disabled={busy || !who}
            className="inline-flex h-11 items-center rounded-full bg-primary px-6 text-sm font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50"
          >
            {t("emp.away.save")}
          </button>
          {delegation.delegate && (
            <button
              type="button"
              disabled={busy}
              onClick={() => save(null)}
              className="inline-flex h-11 items-center rounded-full border border-line-strong bg-surface px-5 text-sm font-medium transition-colors hover:bg-canvas disabled:opacity-60"
            >
              {t("emp.away.takeBack")}
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

function ApprovalCard(props: { approval: ApprovalSummary; onDecided: () => Promise<void>; onError: (caught: unknown) => void }) {
  const { approval } = props;
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  function decide(decision: "approved" | "declined") {
    setBusy(true);
    portalApi.decide(approval.id, decision, note.trim()).then(
      () => {
        toast.success(decision === "approved" ? t("emp.approved") : t("emp.declined"), { detail: `${approval.requester ?? ""} · ${approval.service}` });
        return props.onDecided();
      },
      (caught: unknown) => {
        setBusy(false);
        props.onError(caught);
      },
    );
  }

  return (
    <li className="flex flex-col rounded-2xl border border-line bg-canvas p-5">
      <p className={`${eyebrow} text-muted`}>
        {approval.requester ?? "—"}
        {approval.department ? ` · ${approval.department}` : ""}
      </p>
      <p className="mt-1.5 text-lg font-semibold leading-snug tracking-tight">{approval.service}</p>
      {approval.on_behalf_of && <p className="mt-1 text-xs font-medium text-note-ink">{t("emp.approvals.for", { name: approval.on_behalf_of })}</p>}
      <dl className="mt-3 space-y-2.5">
        {approval.answers.map((answer) => (
          <div key={answer.label}>
            <dt className="text-xs text-muted">{answer.label}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words leading-snug">
              {answer.value === true ? t("emp.yes") : answer.value === false ? t("emp.no") : answer.value}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted">{t("emp.approvals.asked", { when: timeAgo(approval.created_at) })}</p>
      <input
        aria-label={t("emp.approvals.note")}
        className="mt-4 h-11 w-full rounded-xl border border-line bg-surface px-3.5 placeholder:text-muted/70"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder={t("emp.approvals.note")}
        maxLength={500}
      />
      <div className="mt-3 flex gap-2">
        <button
          disabled={busy}
          onClick={() => decide("approved")}
          className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full bg-primary px-5 font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50"
        >
          <Check size={16} aria-hidden="true" />
          {t("emp.approve")}
        </button>
        <button
          disabled={busy}
          onClick={() => decide("declined")}
          className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-full border border-line-strong bg-surface px-5 font-medium transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-50"
        >
          <X size={16} aria-hidden="true" />
          {t("emp.decline")}
        </button>
      </div>
    </li>
  );
}

/** The service's own form. */
function ServiceForm(props: { service: CatalogService; onBack: () => void; onSent: (reference: string) => void; onError: (caught: unknown) => void }) {
  const { service } = props;
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [sending, setSending] = useState(false);
  const uploads = useUploads(portalApi.upload);
  const labels = fileLabels();
  const set = (key: string, value: string | boolean) => setValues((current) => ({ ...current, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    try {
      const created = await portalApi.requestService(service.id, values, uploads.files.map((file) => file.id));
      props.onSent(created.reference);
    } catch (caught) {
      props.onError(caught);
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <button type="button" onClick={props.onBack} className="inline-flex items-center gap-1.5 text-muted hover:text-ink">
        <ArrowLeft size={15} aria-hidden="true" />
        {t("emp.back")}
      </button>
      <h2 className="mt-4 text-2xl font-medium tracking-tight">{service.name}</h2>
      {service.description && <p className="mt-1.5 leading-relaxed text-muted">{service.description}</p>}
      {service.confidential && (
        <p className="mt-4 flex items-start gap-2 rounded-2xl bg-ink px-4 py-3 leading-relaxed text-white">
          <Lock size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          {t("emp.confidentialNote")}
        </p>
      )}
      {service.requires_approval && (
        <p className="mt-4 flex items-start gap-2 rounded-2xl bg-note px-4 py-3 leading-relaxed text-note-ink">
          <Stamp size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
          {t("emp.approvalNote")}
        </p>
      )}

      <div className="mt-6 space-y-5">
        {service.fields.map((field) => {
          const label = (
            <>
              {field.label}
              {!field.required && <span className="font-normal text-muted"> ({t("emp.optional")})</span>}
            </>
          );
          if (field.type === "checkbox") {
            return (
              <label key={field.key} className="flex items-center gap-3 rounded-2xl border border-line px-4 py-3.5 font-medium">
                <input type="checkbox" className="h-4 w-4 accent-ink" checked={values[field.key] === true} onChange={(event) => set(field.key, event.target.checked)} />
                {field.label}
              </label>
            );
          }
          const value = typeof values[field.key] === "string" ? (values[field.key] as string) : "";
          return (
            <label key={field.key} className="block font-medium">
              {label}
              {field.type === "textarea" ? (
                <textarea className={`${fieldClass} resize-y leading-relaxed`} rows={4} value={value} onChange={(event) => set(field.key, event.target.value)} required={field.required} />
              ) : field.type === "select" ? (
                <select className={`${fieldClass} h-12 py-0`} value={value} onChange={(event) => set(field.key, event.target.value)} required={field.required}>
                  <option value="">{t("emp.choose")}</option>
                  {(field.options ?? []).map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type={field.type === "date" ? "date" : "text"}
                  className={`${fieldClass} h-12 py-0`}
                  value={value}
                  onChange={(event) => set(field.key, event.target.value)}
                  required={field.required}
                  maxLength={500}
                />
              )}
            </label>
          );
        })}
      </div>

      <AttachmentList attachments={uploads.files} labels={labels} getLink={portalApi.attachmentLink} onRemove={uploads.remove} />
      {uploads.error !== null && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {uploads.error || labels.failed}
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <AttachButton labels={labels} uploading={uploads.uploading} onPick={(files) => void uploads.add(files)} />
        <button
          type="submit"
          disabled={sending}
          className="inline-flex h-11 items-center gap-2 rounded-full bg-primary px-6 text-[15px] font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50"
        >
          {sending ? t("home.start.sending") : t("emp.submit")}
          <SendHorizontal size={16} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}

/** Where a request has got to: the manager's decision and the steps done. Shown above its conversation. */
export function RequestProgress({ reference }: { reference: string }) {
  const [progress, setProgress] = useState<Awaited<ReturnType<typeof portalApi.progress>> | null>(null);
  useEffect(() => {
    portalApi.progress(reference).then(setProgress, () => setProgress(null));
  }, [reference]);
  if (!progress || (!progress.approval && progress.tasks.total === 0)) return null;
  const { approval, tasks } = progress;
  const name = approval?.approver ?? "";
  return (
    <div className="mt-4 flex flex-wrap gap-2">
      {approval && (
        <p
          className={`inline-flex items-center gap-2 rounded-full px-3.5 py-2 font-medium ${
            approval.status === "approved" ? "bg-primary-soft text-primary-ink" : approval.status === "declined" ? "bg-danger-soft text-danger" : "bg-note text-note-ink"
          }`}
        >
          <Stamp size={15} aria-hidden="true" />
          {t(`emp.progress.${approval.status}`, { name })}
        </p>
      )}
      {tasks.total > 0 && (
        <p className="inline-flex items-center gap-2 rounded-full bg-canvas px-3.5 py-2 font-medium">
          <Check size={15} aria-hidden="true" />
          {t("emp.progress.steps", { done: String(tasks.done), total: String(tasks.total) })}
        </p>
      )}
    </div>
  );
}
