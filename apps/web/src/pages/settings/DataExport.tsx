import { Archive, Check, Clock, Download, History, KeyRound, ListChecks, LoaderCircle, PackageOpen, ScrollText, ShieldCheck, TriangleAlert } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, LIST_ROW, SectionHeading, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, ApiError, type Me, type WorkspaceExport } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, primaryPill } from "../../lib/ui.tsx";

const INCLUDED = [
  "Every request, with its custom fields and verified context",
  "Every message, including internal notes",
  "Your customers, team, queues and saved replies",
  "The files attached to requests",
];
const COUNT_LABEL: [string, string, string][] = [
  ["requests", "request", "requests"],
  ["messages", "message", "messages"],
  ["customers", "customer", "customers"],
  ["attachments", "file", "files"],
];

function size(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A copy of everything the workspace holds, for it to keep or take elsewhere. */
export function DataExportSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [exports, setExports] = useState<WorkspaceExport[] | null>(null);
  const [starting, setStarting] = useState(false);

  const load = useCallback(() => api.adminExports().then((result) => setExports(result.exports), onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  // While one is being built, look again every few seconds and say when it is done.
  const preparing = exports?.some((entry) => entry.status === "pending") ?? false;
  useEffect(() => {
    if (!preparing) return;
    const timer = window.setInterval(() => {
      void api.adminExports().then((result) => {
        setExports(result.exports);
        if (!result.exports.some((entry) => entry.status === "pending")) {
          const latest = result.exports[0];
          if (latest?.status === "ready") toast.success("Your export is ready", { detail: "Download it within 7 days" });
          else if (latest?.status === "failed") toast.error("The export could not be built", { detail: latest.error ?? "Please try again" });
        }
      }, onError);
    }, 3000);
    return () => window.clearInterval(timer);
  }, [preparing, onError]);

  async function start() {
    setStarting(true);
    try {
      await api.startExport();
      toast.info("Preparing your export", { detail: "It will appear here in a moment" });
      await load();
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 409) toast.info(caught.message);
      else onError(caught);
    } finally {
      setStarting(false);
    }
  }

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Your data">
        Take a copy of everything your workspace holds, as one archive of plain files you can open anywhere.
      </PageHeading>

      <section className={SETTINGS_CARD}>
        <CardHeader
          icon={PackageOpen}
          tone="ink"
          title="Export everything"
          description="One archive of plain files, built in the background. You can leave this page while it is prepared."
          meta={
            preparing ? (
              <StatusPill tone="primary" dot>
                Preparing
              </StatusPill>
            ) : undefined
          }
          aside={
            <button className={`${primaryPill} h-10 px-5`} disabled={starting || preparing} onClick={() => void start()}>
              <Archive size={15} aria-hidden="true" />
              {preparing ? "Preparing…" : "Start export"}
            </button>
          }
        />

        <CardSection>
          <div className="grid gap-6 md:grid-cols-2">
            <div>
              <SectionHeading icon={ListChecks} title="What is included" />
              <ul className="mt-4 space-y-3 text-[14px]">
                {INCLUDED.map((line) => (
                  <li key={line} className="flex items-start gap-3">
                    <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full bg-verified-soft text-verified" aria-hidden="true">
                      <Check size={12} strokeWidth={3} />
                    </span>
                    {line}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <SectionHeading icon={ShieldCheck} title="Kept safe" />
              <ul className="mt-4 space-y-3 text-[14px] text-muted">
                <li className="flex items-start gap-3">
                  <KeyRound size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  API keys, signing secrets, webhook secrets and passwords are never included.
                </li>
                <li className="flex items-start gap-3">
                  <Clock size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  The archive is kept for 7 days, then deleted.
                </li>
                <li className="flex items-start gap-3">
                  <ScrollText size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                  Each download is recorded.
                </li>
              </ul>
            </div>
          </div>
        </CardSection>

        <CardSection>
          <SectionHeading icon={History} title="Exports" />
          <div className="mt-4">
            {exports === null && <Loading />}
            {exports && exports.length === 0 && (
              <EmptyState icon={Archive} title="No exports yet">
                Start an export above. It appears here while it is prepared, and you can download it once it is ready.
              </EmptyState>
            )}
            {exports && exports.length > 0 && (
              <ul className="space-y-2">
                {exports.map((entry) => (
                  <ExportRow key={entry.id} entry={entry} />
                ))}
              </ul>
            )}
          </div>
        </CardSection>
      </section>
    </>
  );
}

function ExportRow({ entry }: { entry: WorkspaceExport }) {
  const counts = COUNT_LABEL.filter(([key]) => entry.counts[key] !== undefined).map(([key, one, many]) => {
    const count = entry.counts[key]!;
    return `${count.toLocaleString()} ${count === 1 ? one : many}`;
  });
  const daysLeft = entry.expires_at ? Math.max(1, Math.ceil((Date.parse(entry.expires_at) - Date.now()) / 86_400_000)) : null;

  const pill = { pending: ["primary", "Preparing"], ready: ["good", "Ready"], expired: ["muted", "Expired"], failed: ["danger", "Failed"] } as const;
  const [pillTone, pillText] = pill[entry.status];

  return (
    <li className={`${LIST_ROW} ${entry.status === "expired" ? "bg-stage text-muted" : ""}`}>
      <span
        className={`grid size-10 shrink-0 place-items-center rounded-xl ${
          entry.status === "ready" ? "bg-verified-soft text-verified" : entry.status === "failed" ? "bg-danger-soft text-danger" : entry.status === "expired" ? "bg-canvas text-muted" : "bg-primary-soft text-primary-ink"
        }`}
      >
        {entry.status === "pending" ? (
          <LoaderCircle size={16} className="animate-spin" aria-hidden="true" />
        ) : entry.status === "failed" ? (
          <TriangleAlert size={16} aria-hidden="true" />
        ) : (
          <Archive size={16} aria-hidden="true" />
        )}
      </span>
      <div className="min-w-0 flex-1 basis-56">
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          {entry.status === "pending" && "Being prepared"}
          {entry.status === "ready" && `Workspace archive${entry.size_bytes ? ` · ${size(entry.size_bytes)}` : ""}`}
          {entry.status === "expired" && "Deleted after 7 days"}
          {entry.status === "failed" && "Could not be built"}
          <StatusPill tone={pillTone} dot={entry.status === "pending"}>
            {pillText}
          </StatusPill>
        </p>
        <p className="mt-1 text-[13px] text-muted">
          Started by {entry.requested_by} {timeAgo(entry.created_at)}
          {entry.status === "ready" && daysLeft !== null && ` · kept for ${daysLeft} more ${daysLeft === 1 ? "day" : "days"}`}
        </p>
        {counts.length > 0 && entry.status !== "failed" && <p className="mt-0.5 text-[13px] text-muted">{counts.join(" · ")}</p>}
        {entry.status === "failed" && entry.error && <p className="mt-1 text-[13px] text-danger">{entry.error}</p>}
      </div>
      {entry.status === "ready" && (
        <a href={api.exportDownloadUrl(entry.id)} download className={darkPill}>
          <Download size={15} aria-hidden="true" />
          Download
        </a>
      )}
    </li>
  );
}
