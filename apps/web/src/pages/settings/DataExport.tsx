import { Archive, Download, LoaderCircle, PackageOpen, TriangleAlert } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState } from "react";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type Me, type WorkspaceExport } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, primaryPill } from "../../lib/ui.tsx";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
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

      <div className="space-y-6">
        <section className={`${CARD} p-6 sm:p-7`}>
          <div className="flex flex-wrap items-start gap-x-6 gap-y-5">
            <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-sunken">
              <PackageOpen size={20} aria-hidden="true" />
            </span>
            <div className="min-w-0 flex-1 basis-72">
              <h2 className="text-lg font-medium tracking-tight">Export everything</h2>
              <ul className="mt-3 space-y-1.5 text-muted">
                {INCLUDED.map((line) => (
                  <li key={line} className="flex gap-2.5">
                    <span className="mt-[0.55rem] size-1.5 shrink-0 rounded-full bg-primary-ink" aria-hidden="true" />
                    {line}
                  </li>
                ))}
              </ul>
              <p className="mt-4 text-xs leading-relaxed text-muted">
                API keys, signing secrets, webhook secrets and passwords are never included. The archive is kept for 7 days, then
                deleted. Each download is recorded.
              </p>
            </div>
            <button className={`${primaryPill} h-10 px-5`} disabled={starting || preparing} onClick={() => void start()}>
              <Archive size={15} aria-hidden="true" />
              {preparing ? "Preparing…" : "Start export"}
            </button>
          </div>
        </section>

        {exports === null && <Loading />}
        {exports && exports.length > 0 && (
          <section className={CARD}>
            <div className="px-6 pt-6 sm:px-7">
              <Eyebrow>Exports</Eyebrow>
            </div>
            <ul className="mt-3 divide-y divide-line border-t border-line">
              {exports.map((entry) => (
                <ExportRow key={entry.id} entry={entry} />
              ))}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}

function ExportRow({ entry }: { entry: WorkspaceExport }) {
  const counts = COUNT_LABEL.filter(([key]) => entry.counts[key] !== undefined).map(([key, one, many]) => {
    const count = entry.counts[key]!;
    return `${count.toLocaleString()} ${count === 1 ? one : many}`;
  });
  const daysLeft = entry.expires_at ? Math.max(1, Math.ceil((Date.parse(entry.expires_at) - Date.now()) / 86_400_000)) : null;

  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 sm:px-7">
      <span
        className={`grid size-9 shrink-0 place-items-center rounded-xl ${
          entry.status === "ready" ? "bg-verified-soft text-verified" : entry.status === "failed" ? "bg-danger-soft text-danger" : "bg-sunken text-muted"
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
        <p className="font-medium">
          {entry.status === "pending" && "Being prepared"}
          {entry.status === "ready" && `Ready${entry.size_bytes ? ` · ${size(entry.size_bytes)}` : ""}`}
          {entry.status === "expired" && "Deleted after 7 days"}
          {entry.status === "failed" && "Could not be built"}
        </p>
        <p className="mt-0.5 text-xs text-muted">
          Started by {entry.requested_by} {timeAgo(entry.created_at)}
          {entry.status === "ready" && daysLeft !== null && ` · kept for ${daysLeft} more ${daysLeft === 1 ? "day" : "days"}`}
        </p>
        {counts.length > 0 && entry.status !== "failed" && <p className="mt-1 text-xs text-muted">{counts.join(" · ")}</p>}
        {entry.status === "failed" && entry.error && <p className="mt-1 text-xs text-danger">{entry.error}</p>}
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
