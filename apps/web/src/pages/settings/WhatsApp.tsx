import { Check, Clock, Copy, Link2, MessageCircle, RefreshCw, Webhook } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, Field, FormPage, SETTINGS_CARD, StatusPill } from "../../components/SettingsKit.tsx";
import { api, type Me, type WhatsAppOverview } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

// WhatsApp with customers. The company connects its own WhatsApp Business
// number from Meta; customers' messages become requests, and replies from the
// desk go back on WhatsApp.

const code = "rounded-md bg-stage px-1.5 py-0.5 font-mono text-[12px] text-ink";

export function WhatsAppSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<WhatsAppOverview | null>(null);
  const [page, setPage] = useState<"main" | "connect" | "template">("main");
  const load = useCallback(() => api.whatsapp().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  const back = () => {
    setPage("main");
    void load();
  };

  if (page === "connect" && overview) return <Connect overview={overview} onBack={back} onError={onError} />;
  if (page === "template" && overview?.connection) return <Template overview={overview} onBack={back} onError={onError} />;

  const connection = overview?.connection;
  const failing = !!connection?.last_error && !!connection.last_error_at && (!connection.last_ok_at || connection.last_error_at > connection.last_ok_at);

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="WhatsApp">
        Customers message your WhatsApp Business number, and each conversation becomes a request here. Replies from the desk, the AI agent and
        automations go back on WhatsApp.
      </PageHeading>
      {overview === null && <Loading />}
      {overview && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={MessageCircle}
              tone={connection ? "good" : "primary"}
              title={connection ? `Connected: ${connection.display_phone ?? connection.phone_number_id}` : "Not connected"}
              description={
                connection ? (
                  <>
                    {connection.verified_name ? `${connection.verified_name}. ` : ""}Connected {timeAgo(connection.connected_at)}
                    {connection.connected_by ? ` by ${connection.connected_by}` : ""}. New requests are filed under {connection.application_name}.{" "}
                    {connection.last_inbound_at ? `Last customer message ${timeAgo(connection.last_inbound_at)}.` : "No customer has written yet."}
                  </>
                ) : (
                  "You need a WhatsApp Business number in Meta's WhatsApp Cloud API. Connecting takes about ten minutes."
                )
              }
              meta={
                connection ? (
                  <>
                    {failing ? (
                      <StatusPill tone="danger" dot>
                        Failing
                      </StatusPill>
                    ) : (
                      <StatusPill tone="good" dot>
                        Healthy
                      </StatusPill>
                    )}
                    <StatusPill tone="muted">
                      Last 30 days: {overview.last_30_days.received} in, {overview.last_30_days.sent} out
                      {overview.last_30_days.failed ? `, ${overview.last_30_days.failed} not delivered` : ""}
                    </StatusPill>
                  </>
                ) : undefined
              }
              aside={
                <>
                  <button type="button" className={connection ? pillButton : primaryPill} onClick={() => setPage("connect")}>
                    {!connection && <Link2 size={14} aria-hidden="true" />}
                    {connection ? "Change setup" : "Connect WhatsApp"}
                  </button>
                  {connection && (
                    <ConfirmButton
                      label="Disconnect"
                      question="Disconnect WhatsApp? Customer messages stop coming in, and replies to WhatsApp requests are emailed where the customer has an address. Customers and their requests are kept."
                      onConfirm={() =>
                        api.disconnectWhatsApp().then(() => {
                          toast.success("Disconnected");
                          return load();
                        }, onError)
                      }
                    />
                  )}
                </>
              }
            />
            {connection && failing && (
              <CardSection>
                <p className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                  <span className="font-semibold">Latest problem:</span> {connection.last_error}
                </p>
              </CardSection>
            )}
          </section>

          {connection && (
            <section className={SETTINGS_CARD}>
              <CardHeader
                icon={Webhook}
                tone="plain"
                title="In Meta"
                description="In your Meta app, under WhatsApp, Configuration, edit the webhook and enter these two. Then subscribe to the messages field."
                aside={
                  <button type="button" className={quietButton} onClick={() => void load()}>
                    <RefreshCw size={13} aria-hidden="true" />
                    Refresh
                  </button>
                }
              />
              <CardSection>
                <div className="space-y-4">
                  <CopyRow label="Callback URL" value={overview.webhook_url} />
                  <CopyRow label="Verify token" value={connection.verify_token} />
                </div>
              </CardSection>
            </section>
          )}

          {connection && (
            <section className={SETTINGS_CARD}>
              <CardHeader
                icon={Clock}
                tone="plain"
                title="Replies after 24 hours"
                description={
                  <>
                    WhatsApp lets you reply freely for 24 hours after the customer last wrote. After that it only accepts a message template Meta has
                    approved. {connection.template_name ? (
                      <>
                        Later replies go as <code className={code}>{connection.template_name}</code> ({connection.template_language}), with the reply in its
                        variable.
                      </>
                    ) : (
                      "With no template, a later reply is emailed if the customer has an address, and otherwise marked as not delivered on the request."
                    )}
                  </>
                }
                meta={connection.template_name ? <StatusPill tone="good">Template set</StatusPill> : <StatusPill tone="warn">No template</StatusPill>}
                aside={
                  <button type="button" className={pillButton} onClick={() => setPage("template")}>
                    {connection.template_name ? "Change template" : "Set a template"}
                  </button>
                }
              />
            </section>
          )}
        </div>
      )}
    </>
  );
}

export function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <p className={FIELD_LABEL}>{label}</p>
      <div className="mt-2 flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-xl border border-line bg-stage px-3 py-2.5 font-mono text-[12.5px] text-ink">{value}</code>
        <button
          type="button"
          className={pillButton}
          onClick={() =>
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function Connect(props: { overview: WhatsAppOverview; onBack: () => void; onError: (caught: unknown) => void }) {
  const existing = props.overview.connection;
  const [phoneId, setPhoneId] = useState(existing?.phone_number_id ?? "");
  const [token, setToken] = useState("");
  const [secret, setSecret] = useState("");
  const [application, setApplication] = useState(existing?.application_id ?? props.overview.applications[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveWhatsApp({
        ...(phoneId.trim() !== existing?.phone_number_id ? { phone_number_id: phoneId.trim() } : {}),
        ...(token.trim() ? { access_token: token.trim() } : {}),
        ...(secret.trim() ? { app_secret: secret.trim() } : {}),
        ...(application ? { application_id: application } : {}),
      });
      toast.success(existing ? "Saved" : "WhatsApp connected");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  const steps = [
    <>At developers.facebook.com, create an app of the Business type and add the WhatsApp product. Add your business phone number there.</>,
    <>
      Under WhatsApp, API setup, copy the <span className="font-medium text-ink">phone number ID</span> (not the phone number itself).
    </>,
    <>
      In Meta Business settings, under System users, make a system user with the <code className={code}>whatsapp_business_messaging</code> permission and
      generate a permanent <span className="font-medium text-ink">access token</span> for the app. Temporary tokens stop working after a day.
    </>,
    <>
      Under App settings, Basic, copy the <span className="font-medium text-ink">app secret</span>.
    </>,
  ];
  const ready = phoneId.trim() && (existing || (token.trim() && secret.trim()));
  return (
    <FormPage
      back={{ label: "WhatsApp", onClick: props.onBack }}
      icon={MessageCircle}
      tone="good"
      title={existing ? "Change the WhatsApp setup" : "Connect WhatsApp"}
      description="You set up the number in your own Meta account and give us three things from it. We check them with WhatsApp before saving."
      onSubmit={save}
      wide
      note={existing ? "Leave the token and the secret empty to keep the ones you gave before. Both are kept encrypted and never shown again." : "The token and the secret are kept encrypted and never shown again. Next you'll get the address to enter in Meta."}
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !ready} className={primaryPill}>
            {existing ? "Save" : "Connect"}
          </button>
        </>
      }
    >
      <div>
        <p className={FIELD_LABEL}>In Meta</p>
        <ol className="mt-3 space-y-3">
          {steps.map((step, index) => (
            <li key={index} className="flex gap-3 text-[14px] leading-relaxed">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-stage text-xs font-semibold text-muted" aria-hidden="true">
                {index + 1}
              </span>
              <span className="min-w-0">{step}</span>
            </li>
          ))}
        </ol>
      </div>
      <Field label="Phone number ID">
        <input inputMode="numeric" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={phoneId} onChange={(event) => setPhoneId(event.target.value)} placeholder="1234567890…" required />
      </Field>
      <Field label="Access token" optional={!!existing}>
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={token} onChange={(event) => setToken(event.target.value)} placeholder={existing ? "Unchanged" : "EAAG…"} required={!existing} />
      </Field>
      <Field label="App secret" optional={!!existing} hint="It lets us check that a message really came from WhatsApp.">
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={secret} onChange={(event) => setSecret(event.target.value)} placeholder={existing ? "Unchanged" : ""} required={!existing} />
      </Field>
      {props.overview.applications.length > 1 && (
        <Field label="File new requests under" hint="The application their requests belong to, which decides the queue they go to.">
          <select className={`${fieldClass} h-11`} value={application} onChange={(event) => setApplication(event.target.value)}>
            {props.overview.applications.map((app) => (
              <option key={app.id} value={app.id}>
                {app.name}
              </option>
            ))}
          </select>
        </Field>
      )}
    </FormPage>
  );
}

function Template(props: { overview: WhatsAppOverview; onBack: () => void; onError: (caught: unknown) => void }) {
  const connection = props.overview.connection!;
  const [name, setName] = useState(connection.template_name ?? "");
  const [language, setLanguage] = useState(connection.template_language);
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveWhatsApp({ template_name: name.trim() || null, template_language: language.trim() || "en" });
      toast.success(name.trim() ? "Template saved" : "Template removed");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "WhatsApp", onClick: props.onBack }}
      icon={Clock}
      title="Template for later replies"
      description="Used only for replies sent more than 24 hours after the customer last wrote."
      onSubmit={save}
      wide
      note="Leave the name empty to stop using a template."
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy} className={primaryPill}>
            Save
          </button>
        </>
      }
    >
      <div className="space-y-2 text-[14px] leading-relaxed">
        <p>
          In WhatsApp Manager, create a template in the <span className="font-medium text-ink">Utility</span> category with one variable in its body,
          for example:
        </p>
        <p className="rounded-2xl border border-line bg-stage px-4 py-3 font-mono text-[13px]">We have replied to your request: {"{{1}}"} Reply here to continue.</p>
        <p className="text-muted">The reply goes in the variable, on one line. Once Meta has approved the template, enter its name here.</p>
      </div>
      <Field label="Template name">
        <input autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={name} onChange={(event) => setName(event.target.value)} placeholder="desk_reply" />
      </Field>
      <Field label="Language code" hint="As the template was made in Meta, such as en, en_US or fr.">
        <input autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={language} onChange={(event) => setLanguage(event.target.value)} />
      </Field>
    </FormPage>
  );
}
