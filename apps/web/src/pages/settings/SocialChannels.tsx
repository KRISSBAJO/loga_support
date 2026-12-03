import { Link2, MessagesSquare, Phone, Send, Smartphone, Webhook } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Loading } from "../../components/Loading.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, FIELD_LABEL, Field, FormPage, SETTINGS_CARD, StatusPill, ToggleRow } from "../../components/SettingsKit.tsx";
import { api, type Me, type SocialOverview, type VoiceSettings } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";
import { CopyRow } from "./WhatsApp.tsx";

// Messenger, Instagram and Telegram with customers. Messenger and Instagram
// come through the company's Facebook Page in its own Meta app; Telegram
// through its own bot. Messages become requests, and replies go back.

const code = "rounded-md bg-stage px-1.5 py-0.5 font-mono text-[12px] text-ink";

type Health = { last_ok_at: string | null; last_error: string | null; last_error_at: string | null };
const failing = (health: Health) => !!health.last_error && !!health.last_error_at && (!health.last_ok_at || health.last_error_at > health.last_ok_at);

function HealthPill({ health }: { health: Health }) {
  return failing(health) ? (
    <StatusPill tone="danger" dot>
      Failing
    </StatusPill>
  ) : (
    <StatusPill tone="good" dot>
      Healthy
    </StatusPill>
  );
}

export function SocialChannelsSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<SocialOverview | null>(null);
  const [page, setPage] = useState<"main" | "meta" | "telegram" | "sms" | "voice">("main");
  const [voice, setVoice] = useState<VoiceSettings | null>(null);
  const load = useCallback(() => {
    void api.voiceSettings().then(setVoice, () => undefined);
    return api.social().then(setOverview, onError);
  }, [onError]);
  useEffect(() => {
    void load();
  }, [load]);
  const back = () => {
    setPage("main");
    void load();
  };
  const act = (work: Promise<unknown>, said: string) =>
    work.then(() => {
      toast.success(said);
      return load();
    }, onError);

  if (page === "meta" && overview) return <ConnectMeta overview={overview} onBack={back} onError={onError} />;
  if (page === "telegram" && overview) return <ConnectTelegram overview={overview} onBack={back} onError={onError} />;
  if (page === "sms" && overview) return <ConnectSms overview={overview} onBack={back} onError={onError} />;
  if (page === "voice" && voice?.available) return <VoiceSetup settings={voice} onBack={back} onError={onError} />;

  const metaPage = overview?.meta;
  const bot = overview?.telegram;
  const texts = overview?.sms;
  const counts = (channel: "messenger" | "instagram" | "telegram" | "sms") => {
    const entry = overview?.last_30_days[channel];
    return entry ? `${entry.received} in, ${entry.sent} out${entry.failed ? `, ${entry.failed} not delivered` : ""}` : "";
  };

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Messenger, Instagram, Telegram and SMS">
        Customers message your Facebook Page, your Instagram account, your Telegram bot or your text number, and each conversation becomes a request here. Replies
        from the desk, the AI agent and automations go back where they wrote.
      </PageHeading>
      {overview === null && <Loading />}
      {overview && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={MessagesSquare}
              tone={metaPage ? "good" : "primary"}
              title={metaPage ? `Messenger and Instagram: ${metaPage.page_name ?? metaPage.page_id}` : "Messenger and Instagram: not connected"}
              description={
                metaPage ? (
                  <>
                    Connected {timeAgo(metaPage.connected_at)}
                    {metaPage.connected_by ? ` by ${metaPage.connected_by}` : ""}. New requests are filed under {metaPage.application_name}.{" "}
                    {metaPage.last_inbound_at ? `Last customer message ${timeAgo(metaPage.last_inbound_at)}.` : "No customer has written yet."}
                  </>
                ) : (
                  "Connect your Facebook Page. The Instagram professional account linked to it comes with it."
                )
              }
              meta={metaPage ? <HealthPill health={metaPage} /> : undefined}
              aside={
                <>
                  <button type="button" className={metaPage ? pillButton : primaryPill} onClick={() => setPage("meta")}>
                    {!metaPage && <Link2 size={14} aria-hidden="true" />}
                    {metaPage ? "Change setup" : "Connect Facebook Page"}
                  </button>
                  {metaPage && (
                    <ConfirmButton
                      label="Disconnect"
                      question="Disconnect Messenger and Instagram? Messages stop coming in, and replies to those requests are emailed where the customer has an address."
                      onConfirm={() => act(api.disconnectMetaPage(), "Disconnected")}
                    />
                  )}
                </>
              }
            />
            {metaPage && (
              <CardSection>
                {failing(metaPage) && (
                  <p className="mb-4 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                    <span className="font-semibold">Latest problem:</span> {metaPage.last_error}
                  </p>
                )}
                <ToggleRow
                  title="Messenger"
                  control={<Switch checked={metaPage.messenger_enabled} label="Messenger" onChange={(next) => void act(api.saveMetaPage({ messenger_enabled: next }), next ? "Messenger on" : "Messenger off")} />}
                >
                  Messages to {metaPage.page_name ?? "the page"}. Last 30 days: {counts("messenger")}.
                </ToggleRow>
                <ToggleRow
                  title={metaPage.instagram_username ? `Instagram: @${metaPage.instagram_username}` : "Instagram"}
                  control={
                    metaPage.instagram_id ? (
                      <Switch checked={metaPage.instagram_enabled} label="Instagram" onChange={(next) => void act(api.saveMetaPage({ instagram_enabled: next }), next ? "Instagram on" : "Instagram off")} />
                    ) : (
                      <StatusPill tone="muted">Not linked</StatusPill>
                    )
                  }
                >
                  {metaPage.instagram_id
                    ? `Direct messages to the account. Last 30 days: ${counts("instagram")}.`
                    : "No Instagram professional account is linked to this page. Link one in Meta Business settings, then use Change setup."}
                </ToggleRow>
              </CardSection>
            )}
          </section>

          {metaPage && (
            <section className={SETTINGS_CARD}>
              <CardHeader
                icon={Webhook}
                tone="plain"
                title="In Meta"
                description="In your Meta app, under Webhooks, choose Page and then Instagram, and for each enter these two. Subscribe Page to messages and messaging_postbacks, and Instagram to messages."
              />
              <CardSection>
                <div className="space-y-4">
                  <CopyRow label="Callback URL" value={overview.meta_webhook_url} />
                  <CopyRow label="Verify token" value={metaPage.verify_token} />
                </div>
                <p className="mt-4 text-[13px] leading-relaxed text-muted">
                  To answer more than 24 hours after a customer last wrote (for up to seven days), the app needs Meta's approval for the{" "}
                  <span className="font-medium text-ink">Human Agent</span> permission.
                </p>
              </CardSection>
            </section>
          )}

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={Send}
              tone={bot ? "good" : "primary"}
              title={bot ? `Telegram: @${bot.bot_username}` : "Telegram: not connected"}
              description={
                bot ? (
                  <>
                    Connected {timeAgo(bot.connected_at)}
                    {bot.connected_by ? ` by ${bot.connected_by}` : ""}. New requests are filed under {bot.application_name}. Last 30 days: {counts("telegram")}.
                  </>
                ) : (
                  "Customers message your company's Telegram bot. Making one takes two minutes with @BotFather, and it is set up for you here."
                )
              }
              meta={bot ? <HealthPill health={bot} /> : undefined}
              aside={
                <>
                  <button type="button" className={bot ? pillButton : primaryPill} onClick={() => setPage("telegram")}>
                    {!bot && <Link2 size={14} aria-hidden="true" />}
                    {bot ? "Change setup" : "Connect Telegram"}
                  </button>
                  {bot && (
                    <ConfirmButton
                      label="Disconnect"
                      question="Disconnect the Telegram bot? Messages stop coming in, and replies to those requests are emailed where the customer has an address."
                      onConfirm={() => act(api.disconnectTelegram(), "Disconnected")}
                    />
                  )}
                </>
              }
            />
            {bot && failing(bot) && (
              <CardSection>
                <p className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                  <span className="font-semibold">Latest problem:</span> {bot.last_error}
                </p>
              </CardSection>
            )}
          </section>

          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={Smartphone}
              tone={texts ? "good" : "primary"}
              title={texts ? `SMS: ${texts.phone_number}` : "SMS: not connected"}
              description={
                texts ? (
                  <>
                    Twilio account {texts.account_sid}. Connected {timeAgo(texts.connected_at)}
                    {texts.connected_by ? ` by ${texts.connected_by}` : ""}. New requests are filed under {texts.application_name}. Last 30 days: {counts("sms")}.
                    Someone who texts and uses WhatsApp from the same number is one customer.
                  </>
                ) : (
                  "Customers text your company's number. You need a Twilio number that can receive texts in your country; Twilio charges for each text."
                )
              }
              meta={texts ? <HealthPill health={texts} /> : undefined}
              aside={
                <>
                  <button type="button" className={texts ? pillButton : primaryPill} onClick={() => setPage("sms")}>
                    {!texts && <Link2 size={14} aria-hidden="true" />}
                    {texts ? "Change setup" : "Connect SMS"}
                  </button>
                  {texts && (
                    <ConfirmButton
                      label="Disconnect"
                      question="Disconnect SMS? Texts stop coming in, and replies to those requests are emailed where the customer has an address."
                      onConfirm={() => act(api.disconnectSms(), "Disconnected")}
                    />
                  )}
                </>
              }
            />
            {texts && failing(texts) && (
              <CardSection>
                <p className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
                  <span className="font-semibold">Latest problem:</span> {texts.last_error}
                </p>
              </CardSection>
            )}
            {texts && voice?.available && (
              <CardSection>
                <ToggleRow
                  title={
                    <span className="inline-flex items-center gap-2">
                      <Phone size={14} aria-hidden="true" />
                      Phone calls {voice.enabled ? <StatusPill tone="good">On</StatusPill> : <StatusPill tone="muted">Off</StatusPill>}
                    </span>
                  }
                  control={
                    <button type="button" className={pillButton} onClick={() => setPage("voice")}>
                      {voice.enabled ? "Change" : "Set up calls"}
                    </button>
                  }
                >
                  {voice.enabled
                    ? `${
                        voice.schedule_ids.length
                          ? `Calls to ${texts.phone_number} ring whoever is on call on ${voice.schedules
                              .filter((schedule) => voice.schedule_ids.includes(schedule.id))
                              .map((schedule) => schedule.name)
                              .join(" and ")}${voice.voicemail ? ", then go to voicemail" : ""}.`
                          : `Calls to ${texts.phone_number} go straight to voicemail: no rota is chosen.`
                      } Every call is written on the customer's request.`
                    : `Customers can call ${texts.phone_number} too: it rings whoever is on call, takes a voicemail when nobody answers, and the team can call customers back from a request.`}
                </ToggleRow>
              </CardSection>
            )}
          </section>
        </div>
      )}
    </>
  );
}

function Steps({ steps }: { steps: ReactNode[] }) {
  return (
    <div>
      <p className={FIELD_LABEL}>Before you start</p>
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
  );
}

function ApplicationField(props: { overview: SocialOverview; value: string; onChange: (value: string) => void }) {
  if (props.overview.applications.length < 2) return null;
  return (
    <Field label="File new requests under" hint="The application their requests belong to, which decides the queue they go to.">
      <select className={`${fieldClass} h-11`} value={props.value} onChange={(event) => props.onChange(event.target.value)}>
        {props.overview.applications.map((app) => (
          <option key={app.id} value={app.id}>
            {app.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

function ConnectMeta(props: { overview: SocialOverview; onBack: () => void; onError: (caught: unknown) => void }) {
  const existing = props.overview.meta;
  const [pageId, setPageId] = useState(existing?.page_id ?? "");
  const [token, setToken] = useState("");
  const [secret, setSecret] = useState("");
  const [application, setApplication] = useState(existing?.application_id ?? props.overview.applications[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveMetaPage({
        ...(pageId.trim() !== existing?.page_id ? { page_id: pageId.trim() } : {}),
        ...(token.trim() ? { access_token: token.trim() } : {}),
        ...(secret.trim() ? { app_secret: secret.trim() } : {}),
        ...(application ? { application_id: application } : {}),
      });
      toast.success(existing ? "Saved" : "Facebook Page connected");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  const ready = pageId.trim() && (existing || (token.trim() && secret.trim()));
  return (
    <FormPage
      back={{ label: "Messenger, Instagram, Telegram and SMS", onClick: props.onBack }}
      icon={MessagesSquare}
      tone="good"
      title={existing ? "Change the Facebook Page setup" : "Connect your Facebook Page"}
      description="You set it up in your own Meta account and give us three things. We check them with Meta before saving."
      onSubmit={save}
      wide
      note={existing ? "Leave the token and the secret empty to keep the ones you gave before." : "The token and the secret are kept encrypted and never shown again. Next you'll get the address to enter in Meta."}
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
      <Steps
        steps={[
          <>At developers.facebook.com, use your Business app (the WhatsApp one is fine) and add the Messenger product, and Instagram if you want it.</>,
          <>For Instagram, link your Instagram professional account to the Facebook Page in Meta Business settings.</>,
          <>
            Make a long-lived <span className="font-medium text-ink">page access token</span> with <code className={code}>pages_messaging</code>,{" "}
            <code className={code}>pages_manage_metadata</code> and, for Instagram, <code className={code}>instagram_manage_messages</code>.
          </>,
          <>
            Copy the <span className="font-medium text-ink">Page ID</span> (in the page's About section) and the <span className="font-medium text-ink">app secret</span>{" "}
            (App settings, Basic).
          </>,
        ]}
      />
      <Field label="Page ID">
        <input inputMode="numeric" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={pageId} onChange={(event) => setPageId(event.target.value)} required />
      </Field>
      <Field label="Page access token" optional={!!existing}>
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={token} onChange={(event) => setToken(event.target.value)} placeholder={existing ? "Unchanged" : "EAA…"} required={!existing} />
      </Field>
      <Field label="App secret" optional={!!existing} hint="It lets us check that a message really came from Meta.">
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={secret} onChange={(event) => setSecret(event.target.value)} placeholder={existing ? "Unchanged" : ""} required={!existing} />
      </Field>
      <ApplicationField overview={props.overview} value={application} onChange={setApplication} />
    </FormPage>
  );
}

function ConnectTelegram(props: { overview: SocialOverview; onBack: () => void; onError: (caught: unknown) => void }) {
  const existing = props.overview.telegram;
  const [token, setToken] = useState("");
  const [application, setApplication] = useState(existing?.application_id ?? props.overview.applications[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveTelegram({ ...(token.trim() ? { bot_token: token.trim() } : {}), ...(application ? { application_id: application } : {}) });
      toast.success(existing ? "Saved" : "Telegram connected");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Messenger, Instagram, Telegram and SMS", onClick: props.onBack }}
      icon={Send}
      tone="good"
      title={existing ? "Change the Telegram setup" : "Connect Telegram"}
      description="Your own bot, which customers find by its @name. We register it with Telegram for you."
      onSubmit={save}
      wide
      note={existing ? "Leave the token empty to keep the bot you connected." : "The token is kept encrypted and never shown again."}
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || (!existing && !token.trim())} className={primaryPill}>
            {existing ? "Save" : "Connect"}
          </button>
        </>
      }
    >
      <Steps
        steps={[
          <>
            In Telegram, open <span className="font-medium text-ink">@BotFather</span> and send <code className={code}>/newbot</code>. Give it your company's name and an
            @name ending in bot.
          </>,
          <>BotFather answers with the bot's token. Copy it here.</>,
          <>Put the bot's link (t.me/yourbot) on your website and in your emails, so customers can find it.</>,
        ]}
      />
      <Field label="Bot token" optional={!!existing}>
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={token} onChange={(event) => setToken(event.target.value)} placeholder={existing ? "Unchanged" : "123456789:AA…"} required={!existing} />
      </Field>
      <ApplicationField overview={props.overview} value={application} onChange={setApplication} />
    </FormPage>
  );
}

function ConnectSms(props: { overview: SocialOverview; onBack: () => void; onError: (caught: unknown) => void }) {
  const existing = props.overview.sms;
  const [sid, setSid] = useState("");
  const [token, setToken] = useState("");
  const [number, setNumber] = useState(existing?.phone_number ?? "");
  const [application, setApplication] = useState(existing?.application_id ?? props.overview.applications[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveSms({
        ...(sid.trim() ? { account_sid: sid.trim() } : {}),
        ...(token.trim() ? { auth_token: token.trim() } : {}),
        ...(number.trim() && number.trim() !== existing?.phone_number ? { phone_number: number.trim() } : {}),
        ...(application ? { application_id: application } : {}),
      });
      toast.success(existing ? "Saved" : "SMS connected");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Messenger, Instagram, Telegram and SMS", onClick: props.onBack }}
      icon={Smartphone}
      tone="good"
      title={existing ? "Change the SMS setup" : "Connect SMS"}
      description="Your own Twilio number. We check it with Twilio and point its incoming texts here for you."
      onSubmit={save}
      wide
      note={existing ? "Leave the SID and token empty to keep the ones you gave before." : "The auth token is kept encrypted and never shown again."}
      actions={
        <>
          <button type="button" className={pillButton} onClick={props.onBack}>
            Cancel
          </button>
          <button type="submit" disabled={busy || (!existing && (!sid.trim() || !token.trim() || !number.trim()))} className={primaryPill}>
            {existing ? "Save" : "Connect"}
          </button>
        </>
      }
    >
      <Steps
        steps={[
          <>In Twilio, buy a number that can receive SMS in your country (Phone Numbers, Buy a number, with SMS ticked).</>,
          <>On the Twilio console's home page, copy the <span className="font-medium text-ink">Account SID</span> and the <span className="font-medium text-ink">Auth token</span>.</>,
          <>Under Messaging, Geographic permissions, allow the countries your customers text from.</>,
        ]}
      />
      <Field label="Account SID" optional={!!existing}>
        <input autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={sid} onChange={(event) => setSid(event.target.value)} placeholder={existing ? existing.account_sid : "AC…"} required={!existing} />
      </Field>
      <Field label="Auth token" optional={!!existing}>
        <input type="password" autoComplete="off" className={`${fieldClass} h-11 font-mono text-[13px]`} value={token} onChange={(event) => setToken(event.target.value)} placeholder={existing ? "Unchanged" : ""} required={!existing} />
      </Field>
      <Field label="The number customers text" hint="With the country code, for example +234 901 234 5678.">
        <input type="tel" autoComplete="off" className={`${fieldClass} h-11`} value={number} onChange={(event) => setNumber(event.target.value)} placeholder="+234 901 234 5678" required />
      </Field>
      <ApplicationField overview={props.overview} value={application} onChange={setApplication} />
    </FormPage>
  );
}

function VoiceSetup(props: { settings: Extract<VoiceSettings, { available: true }>; onBack: () => void; onError: (caught: unknown) => void }) {
  // Opening this page is to take calls; switching them off is one tap here.
  const [enabled, setEnabled] = useState<boolean>(true);
  const [rotas, setRotas] = useState<string[]>(props.settings.schedule_ids);
  const [greeting, setGreeting] = useState(props.settings.greeting ?? "");
  const [voicemail, setVoicemail] = useState(props.settings.voicemail);
  const [busy, setBusy] = useState(false);
  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.saveVoiceSettings({ enabled, schedule_ids: rotas, greeting: greeting.trim() || null, voicemail });
      toast.success(enabled ? "Calls are on" : "Calls are off");
      props.onBack();
    } catch (error) {
      props.onError(error);
      setBusy(false);
    }
  }
  return (
    <FormPage
      back={{ label: "Messenger, Instagram, Telegram and SMS", onClick: props.onBack }}
      icon={Phone}
      tone="good"
      title="Phone calls"
      description="On the same Twilio number as your texts. Calls ring the people on call, at the numbers they have confirmed in their notification settings."
      onSubmit={save}
      wide
      note="Twilio charges for calls, and for forwarding them to the team's phones."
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
      <ToggleRow title="Take calls on this number" control={<Switch checked={enabled} label="Take calls" onChange={setEnabled} />}>
        Off, calls to the number aren't answered here.
      </ToggleRow>
      <div>
        <p className={FIELD_LABEL}>Ring whoever is on call on</p>
        {props.settings.schedules.length === 0 ? (
          <p className="mt-2 text-[13px] text-muted">No rotas yet. Make one under On call, or turn on voicemail so calls are still taken.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {props.settings.schedules.map((schedule) => (
              <li key={schedule.id}>
                <label className="flex items-center gap-2.5 text-[14px]">
                  <input
                    type="checkbox"
                    checked={rotas.includes(schedule.id)}
                    onChange={(event) => setRotas((current) => (event.target.checked ? [...current, schedule.id] : current.filter((id) => id !== schedule.id)))}
                  />
                  {schedule.name}
                </label>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-2 text-xs leading-relaxed text-muted">The person on call on each rota is rung at the same time; the first to answer takes the call and hears who is calling.</p>
      </div>
      <Field label="Greeting" optional hint="Read to the caller before their call is put through, for example: Thank you for calling Omoshow support.">
        <textarea rows={2} maxLength={500} className={`${fieldClass} py-2.5`} value={greeting} onChange={(event) => setGreeting(event.target.value)} />
      </Field>
      <ToggleRow title="Voicemail" control={<Switch checked={voicemail} label="Voicemail" onChange={setVoicemail} />}>
        When nobody answers, the caller can leave a message of up to three minutes. It plays from the request.
      </ToggleRow>
    </FormPage>
  );
}
