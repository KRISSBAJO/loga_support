import { AppWindow, Globe, Info, ListChecks, Pencil } from "lucide-react";
import { Loading } from "../../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, FIELD_LABEL, FormPage, IconTile, SectionHeading, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { darkPill, pillButton, primaryPill } from "../../lib/ui.tsx";

// Which sites may show the help center inside their own pages. With no list,
// any site may. With one, the help center will not draw itself inside a page
// that is not on it.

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
      <FormPage
        back={{ label: "Back to widget", onClick: () => setEditing(false) }}
        icon={AppWindow}
        title="Sites that may show your widget"
        description="The addresses of the sites your widget is on. Anywhere else, the help center will refuse to open inside the page."
        onSubmit={submit}
        note="A site on a different subdomain is a different site, so list each one. Up to twenty."
        actions={
          <>
            <button type="button" onClick={() => setEditing(false)} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || typed.length === 0} className={primaryPill}>
              Save
            </button>
          </>
        }
      >
        <div>
          <label className={`${FIELD_LABEL} block`} htmlFor="widget-sites">
            One site on each line
          </label>
          <textarea
            id="widget-sites"
            className="mt-2 min-h-40 w-full rounded-xl border border-line bg-surface px-3.5 py-3 font-mono text-[13px] leading-relaxed placeholder:text-muted"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={"https://www.yourcompany.com\nhttps://app.yourcompany.com"}
            spellCheck={false}
            autoFocus
            required
          />
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            The address alone, without a page: https://www.yourcompany.com.
            {typed.length > 0 && ` ${typed.length} ${typed.length === 1 ? "site" : "sites"} listed.`}
          </p>
        </div>
      </FormPage>
    );
  }

  return (
    <>
      <PageHeading trail="Settings" title="Widget">
        Where your help center may be shown inside another site's page. Your help center at its own address is not affected.
      </PageHeading>

      {sites === undefined && <Loading />}

      {sites !== undefined && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={AppWindow}
            tone={sites === null ? "plain" : "good"}
            title={sites === null ? "Any site" : `${sites.length} ${sites.length === 1 ? "site" : "sites"}`}
            description={
              sites === null
                ? "Anyone can put your widget on their page. Customers still have to sign in to see anything of theirs."
                : "The widget opens only inside pages on these sites. Anywhere else, it refuses to draw itself."
            }
            meta={
              sites === null ? (
                <StatusPill tone="muted" dot>
                  Open to any site
                </StatusPill>
              ) : (
                <StatusPill tone="good" dot>
                  Limited to your list
                </StatusPill>
              )
            }
            aside={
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
            }
          />

          <CardSection>
            <SectionHeading icon={ListChecks} title="The widget may be shown on" />
            {sites === null ? (
              <div className="mt-4">
                <EmptyState icon={Globe} title="No list of sites yet">
                  Choose the sites your widget is on, and the help center will refuse to open inside any other page.
                </EmptyState>
              </div>
            ) : (
              <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
                {sites.map((site) => (
                  <li key={site} className="flex items-center gap-4 bg-surface px-4 py-3.5">
                    <IconTile icon={Globe} tone="plain" size="sm" />
                    <span className="min-w-0 flex-1 break-all font-mono text-[13px] text-ink">{site}</span>
                    <StatusPill tone="good">Allowed</StatusPill>
                  </li>
                ))}
              </ul>
            )}
          </CardSection>

          {sites && (
            <CardSection className="flex flex-wrap items-center justify-between gap-3">
              {opening ? (
                <>
                  <span className="text-[13px] text-muted">Any site will be able to show your widget.</span>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setOpening(false)} className={pillButton}>
                      Keep the list
                    </button>
                    <button type="button" disabled={busy} onClick={() => void save(null, "Saved. The widget opens on any site.")} className={darkPill}>
                      Yes, allow any site
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <span className="text-[13px] text-muted">Drop the list and let the widget open anywhere.</span>
                  <button type="button" onClick={() => setOpening(true)} className={pillButton}>
                    Allow any site
                  </button>
                </>
              )}
            </CardSection>
          )}
        </section>
      )}

      <p className="mt-6 flex max-w-2xl items-start gap-2 text-xs leading-relaxed text-muted">
        <Info size={14} className="mt-px shrink-0" aria-hidden="true" />
        <span>
          The check is made by the help center itself, inside the frame, where the page around it cannot interfere. Changes here are written to the audit log.
        </span>
      </p>
    </>
  );
}
