import { CheckCircle2, ExternalLink, KeyRound, PlugZap, Video } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, Field, FormPage, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, type Me, type VideoSettings } from "../../lib/api.ts";
import { clockTime } from "../../lib/time.ts";
import { forgetCallsEnabled } from "../../lib/calls.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// Voice and video calls, through Patvero. Connected once with a Patvero API
// key; then anyone working the desk can start a call from a channel, a direct
// message, an incident or a request. The key is kept encrypted and never shown.

/** Patvero's own mark, from its brand files. */
export const PATVERO_LOGO = "/integrations/patvero.svg";

export function VideoCallsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [settings, setSettings] = useState<VideoSettings | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [testing, setTesting] = useState(false);
  const load = useCallback(() => api.videoSettings().then(setSettings, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  if (connecting && settings) {
    return (
      <ConnectPatvero
        defaultUrl={settings.connection?.api_url ?? settings.default_api_url}
        replacing={settings.connection !== null}
        onBack={() => setConnecting(false)}
        onDone={(next) => {
          forgetCallsEnabled();
          setSettings(next);
          setConnecting(false);
          toast.success(next.connection?.account_name ? `Connected to ${next.connection.account_name} on Patvero` : "Patvero is connected");
        }}
      />
    );
  }

  const connection = settings?.connection ?? null;
  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Video calls">
        Start a voice or video call from a channel, a direct message, an incident or a request. Calls are hosted by Patvero: the room is made at once, everyone
        in the conversation is invited by email, and a card with the way in is left in the conversation.
      </PageHeading>
      {settings === null && <Loading />}
      {settings && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            logo={{ src: PATVERO_LOGO, alt: "Patvero" }}
            title="Patvero"
            description={connection ? `Connected${connection.account_name ? ` to ${connection.account_name}` : ""}.` : "Not connected yet."}
            meta={
              connection ? (
                connection.error ? (
                  <StatusPill tone="danger" dot>
                    Needs attention
                  </StatusPill>
                ) : (
                  <StatusPill tone="good" dot>
                    Working
                  </StatusPill>
                )
              ) : undefined
            }
            aside={
              <button type="button" className={connection ? pillButton : primaryPill} onClick={() => setConnecting(true)}>
                <KeyRound size={14} aria-hidden="true" />
                {connection ? "Replace the key" : "Connect Patvero"}
              </button>
            }
          />
          <CardSection>
            {connection ? (
              <div className="space-y-4">
                {connection.error && <p className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger">{connection.error}</p>}
                <dl className="grid gap-x-6 gap-y-3 text-[13px] sm:grid-cols-[10rem_1fr]">
                  <dt className="text-muted">Patvero workspace</dt>
                  <dd className="font-medium">{connection.account_name ?? "—"}</dd>
                  <dt className="text-muted">Address</dt>
                  <dd className="break-all font-mono text-xs">{connection.api_url}</dd>
                  <dt className="text-muted">Last worked</dt>
                  <dd>{connection.ok_at ? clockTime(connection.ok_at) : "—"}</dd>
                  <dt className="text-muted">Connected by</dt>
                  <dd>{connection.connected_by ?? "—"}</dd>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={pillButton}
                    disabled={testing}
                    onClick={() => {
                      setTesting(true);
                      void api.testVideo().then(
                        (result) => {
                          if (result.ok) toast.success("Patvero answered. Calls will work.");
                          else toast.error(result.error ?? "Patvero did not answer.");
                          setTesting(false);
                          void load();
                        },
                        (caught: unknown) => {
                          setTesting(false);
                          onError(caught);
                        },
                      );
                    }}
                  >
                    <PlugZap size={14} aria-hidden="true" />
                    {testing ? "Asking Patvero…" : "Test the connection"}
                  </button>
                  <ConfirmButton
                    label="Disconnect"
                    question="Disconnect Patvero? Nobody will be able to start a call until it is connected again. Calls already made stay in Patvero."
                    onConfirm={() =>
                      api.disconnectVideo().then(() => {
                        forgetCallsEnabled();
                        return load();
                      }, onError)
                    }
                  />
                </div>
              </div>
            ) : (
              <EmptyState icon={Video} title="Calls are off">
                Connect Patvero with an API key from your Patvero workspace, made with the scopes meetings.write and workspace.read.
              </EmptyState>
            )}
          </CardSection>
        </section>
      )}
    </>
  );
}

/** Connecting, or replacing the key: a page of its own, with a way back. Patvero is asked before anything is saved. */
function ConnectPatvero(props: { defaultUrl: string; replacing: boolean; onBack: () => void; onDone: (next: VideoSettings) => void }) {
  const [apiUrl, setApiUrl] = useState(props.defaultUrl);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      props.onDone(await api.saveVideo({ api_url: apiUrl.trim(), api_key: apiKey.trim() }));
    } catch (caught) {
      setError(caught instanceof Error && caught.message ? caught.message : "Patvero could not be reached.");
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Video calls", onClick: props.onBack }}
      icon={Video}
      title={props.replacing ? "Replace the Patvero key" : "Connect Patvero"}
      description="Patvero is asked whether the key works before anything is saved. The key is kept encrypted and never shown again."
      onSubmit={save}
      note="In Patvero: your workspace's settings, API keys, new key, with the scopes meetings.write and workspace.read. Calls are hosted by whoever made the key."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" className={primaryPill} disabled={busy || apiKey.trim().length < 8}>
            <CheckCircle2 size={14} aria-hidden="true" />
            {busy ? "Asking Patvero…" : "Check and connect"}
          </button>
        </>
      }
    >
      <Field label="API key">
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono`} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Paste the key from Patvero" required autoFocus />
      </Field>
      <Field label="Patvero's address" hint="Leave it as it is unless Patvero told you otherwise.">
        <input className={`${fieldClass} h-11 font-mono text-[13px]`} value={apiUrl} onChange={(event) => setApiUrl(event.target.value)} />
      </Field>
      <div className="flex items-center gap-3 rounded-2xl bg-stage px-4 py-3">
        <img src={PATVERO_LOGO} alt="" className="size-9 shrink-0 rounded-xl bg-surface p-0.5" />
        <p className="text-[13px] leading-relaxed text-muted">Calls are made and hosted in Patvero. LogaRelay keeps only a record of who started a call, where, and its link.</p>
      </div>
      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
          {error}
        </p>
      )}
      <a href="https://www.patvero.com" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
        Open Patvero
        <ExternalLink size={13} aria-hidden="true" />
      </a>
    </FormPage>
  );
}
