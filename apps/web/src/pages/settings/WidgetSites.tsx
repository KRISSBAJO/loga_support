import { ArrowLeft, AppWindow, Pencil } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// Which sites may show the help center inside their own pages. With no list,
// any site may. With one, the help center will not draw itself inside a page
// that is not on it.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

export function WidgetSitesSettings({ onError }: { onError: (caught: unknown) => void }) {
  const [sites, setSites] = useState<string[] | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [opening, setOpening] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.widgetSites().then((result) => setSites(result.sites), onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function save(next: string[] | null, said: string) {
    setBusy(true);
    try {
      setSites((await api.saveWidgetSites(next)).sites);
      setEditing(false);
      setOpening(false);
      toast.success(said);
    } catch (error) {
      onError(error);
    } finally {
      setBusy(false);
    }
  }

  const typed = text.split(/[\n,]+/).map((line) => line.trim()).filter(Boolean);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(typed, "Saved. The widget now opens only on those sites.");
  };

  if (sites !== undefined && editing) {
    return (
      <>
        <button type="button" onClick={() => setEditing(false)} className={`${quietButton} -ml-2 mb-3`}>
          <ArrowLeft size={14} aria-hidden="true" />
          Back to widget
        </button>
        <PageHeading trail="Settings / Widget" title="Sites that may show your widget">
          The addresses of the sites your widget is on. Anywhere else, the help center will refuse to open inside the page.
        </PageHeading>
        <form onSubmit={submit} className={`${CARD} max-w-xl px-6 py-6`}>
          <label className="block font-medium" htmlFor="widget-sites">
            One site on each line
          </label>
          <textarea
            id="widget-sites"
            className="mt-2 min-h-36 w-full rounded-xl border border-line bg-surface px-3 py-2.5 font-mono text-[13px] leading-relaxed placeholder:text-muted"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={"https://www.yourcompany.com\nhttps://app.yourcompany.com"}
            spellCheck={false}
            autoFocus
            required
          />
          <p className="mt-2 text-xs leading-relaxed text-muted">
            The address alone, without a page: https://www.yourcompany.com. A site on a different subdomain is a different site, so list each
            one. Up to twenty.
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="submit" disabled={busy || typed.length === 0} className={primaryPill}>
              Save
            </button>
            <button type="button" onClick={() => setEditing(false)} className={pillButton}>
              Cancel
            </button>
          </div>
        </form>
      </>
    );
  }

  return (
    <>
      <PageHeading trail="Settings" title="Widget">
        Where your help center may be shown inside another site's page. Your help center at its own address is not affected.
      </PageHeading>

      {sites === undefined && <Loading />}

      {sites !== undefined && (
        <section className={`${CARD} flex flex-wrap items-start gap-5 px-6 py-6`}>
          <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-stage">
            <AppWindow size={19} aria-hidden="true" />
          </span>
          <div className="min-w-0 flex-1 basis-64">
            <p className="text-xs text-muted">The widget may be shown on</p>
            {sites === null ? (
              <>
                <p className="mt-1 text-lg font-medium tracking-tight">Any site</p>
                <p className="mt-2 leading-relaxed text-muted">
                  Anyone can put your widget on their page. Customers still have to sign in to see anything of theirs.
                </p>
              </>
            ) : (
              <ul className="mt-2 space-y-1">
                {sites.map((site) => (
                  <li key={site} className="break-all font-mono text-[13px]">
                    {site}
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button
            onClick={() => {
              setText((sites ?? []).join("\n"));
              setEditing(true);
            }}
            className={sites === null ? primaryPill : pillButton}
          >
            {sites !== null && <Pencil size={14} aria-hidden="true" />}
            {sites === null ? "Choose sites" : "Change"}
          </button>
        </section>
      )}

      {sites && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          {opening ? (
            <>
              <span className="text-muted">Any site will be able to show your widget.</span>
              <button type="button" disabled={busy} onClick={() => void save(null, "Saved. The widget opens on any site.")} className={darkPill}>
                Yes, allow any site
              </button>
              <button type="button" onClick={() => setOpening(false)} className={pillButton}>
                Keep the list
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setOpening(true)} className={pillButton}>
              Allow any site
            </button>
          )}
        </div>
      )}

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        The check is made by the help center itself, inside the frame, where the page around it cannot interfere. Changes here are written to
        the audit log.
      </p>
    </>
  );
}
