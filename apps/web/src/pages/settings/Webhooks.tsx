import { toast } from "../../lib/toast.tsx";
import { Loading } from "../../components/Loading.tsx";
import { ArrowUpRight, BookOpen, Check, Copy, History, Pencil, Plus, RefreshCw, RotateCw, Send, Webhook } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Dialog } from "../../components/Dialog.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { CardHeader, CardSection, EmptyState, FIELD_LABEL, Field, FormPage, SETTINGS_CARD, SectionHeading, StatusPill, type Tone } from "../../components/SettingsKit.tsx";
import { api, ApiError, type Me, type WebhookDelivery, type WebhookEndpoint, type WebhooksOverview } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

/** Outbound webhooks: the workspace's own systems are told when something happens to a request. */
export function WebhooksSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<WebhooksOverview | null>(null);
  const [editing, setEditing] = useState<WebhookEndpoint | "new" | null>(null);
  const setNotice = (message: string | null) => {
    if (message) toast.say(message);
  };

  const load = useCallback(() => api.adminWebhooks().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = (action: () => Promise<unknown>, done?: string) =>
    action().then(() => {
      setNotice(done ?? null);
      return load();
    }, onError);

  // Adding or editing an endpoint opens on its own page, with a way back.
  if (editing && overview) {
    return (
      <EndpointPage
        endpoint={editing === "new" ? null : editing}
        events={overview.events}
        environments={overview.environments}
        onClose={() => setEditing(null)}
        onSaved={(message) => {
          setEditing(null);
          setNotice(message);
          void load();
        }}
      />
    );
  }

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Webhooks">
        Tell your own systems when something happens to a request. Each delivery is signed, so your server can check it really
        came from here. Internal notes are never sent.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && (
        <div className="space-y-6">
          <section className={SETTINGS_CARD}>
            <CardHeader
              icon={BookOpen}
              tone="plain"
              title="How deliveries work"
              description={
                <>
                  We send a POST with a JSON body to your address and expect a 2xx answer within 10 seconds. Anything else is tried
                  again, eight times over about an hour and a half.{" "}
                  <a href="/docs#webhooks" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-ink underline underline-offset-2">
                    Verifying the signature
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </a>
                </>
              }
              aside={
                <button className={primaryPill} onClick={() => setEditing("new")}>
                  <Plus size={15} aria-hidden="true" />
                  Add endpoint
                </button>
              }
            />
          </section>

          {overview.endpoints.length === 0 && (
            <EmptyState icon={Webhook} tone="primary" title="No endpoints yet">
              Add the address of a server of yours that should hear about requests. Each one gets its own signing secret.
            </EmptyState>
          )}

          {overview.endpoints.map((endpoint) => (
            <section key={endpoint.id} className={SETTINGS_CARD}>
              <CardHeader
                icon={Webhook}
                tone={endpoint.enabled ? "primary" : "muted"}
                title={<span className="break-all font-mono text-[15px]">{endpoint.url}</span>}
                description={endpoint.description ?? undefined}
                meta={
                  <>
                    {endpoint.enabled ? (
                      <StatusPill tone="good" dot>
                        On
                      </StatusPill>
                    ) : (
                      <StatusPill tone="muted" dot>
                        Turned off: nothing new is sent
                      </StatusPill>
                    )}
                    {overview.environments?.filter(({ id }) => id === endpoint.environment_id).map((scope) => (
                      <StatusPill key={scope.id} tone="muted">{scope.application} · {scope.name}</StatusPill>
                    ))}
                  </>
                }
                aside={
                  <Switch
                    checked={endpoint.enabled}
                    label={`Send deliveries to ${endpoint.url}`}
                    onChange={(enabled) => void act(() => api.updateWebhook(endpoint.id, { enabled }))}
                  />
                }
              />

              <CardSection>
                <SectionHeading icon={Send} title="Sends when" />
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {endpoint.events.map((event) => (
                    <span key={event} className="rounded-full bg-stage px-2.5 py-1 font-mono text-xs">
                      {event}
                    </span>
                  ))}
                </div>
                <div className="mt-5 flex flex-wrap items-center gap-2">
                  <button
                    className={pillButton}
                    disabled={!endpoint.enabled}
                    onClick={() => void act(() => api.testWebhook(endpoint.id), "A test delivery is on its way. Refresh in a moment to see how it went.")}
                  >
                    <Send size={14} aria-hidden="true" />
                    Send test
                  </button>
                  <button className={pillButton} onClick={() => setEditing(endpoint)}>
                    <Pencil size={14} aria-hidden="true" />
                    Edit
                  </button>
                  <span className="ml-auto">
                    <ConfirmButton
                      label="Remove"
                      question="Remove this endpoint and its delivery history?"
                      onConfirm={() => act(() => api.deleteWebhook(endpoint.id), "The endpoint was removed.")}
                    />
                  </span>
                </div>
              </CardSection>

              <CardSection>
                <SectionHeading
                  icon={History}
                  title="Recent deliveries"
                  aside={
                    <button className={quietButton} onClick={() => void load()}>
                      <RefreshCw size={13} aria-hidden="true" />
                      Refresh
                    </button>
                  }
                />
                {endpoint.deliveries.length === 0 ? (
                  <div className="mt-4">
                    <EmptyState icon={Send} title="Nothing has been sent yet">
                      Send a test, or wait for the next request event. Each delivery shows here with how it went.
                    </EmptyState>
                  </div>
                ) : (
                  <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line">
                    {endpoint.deliveries.map((delivery) => (
                      <DeliveryRow
                        key={delivery.id}
                        delivery={delivery}
                        onRetry={() => act(() => api.retryWebhookDelivery(delivery.id), "The delivery is being sent again.")}
                      />
                    ))}
                  </ul>
                )}
              </CardSection>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

const STATUS: Record<WebhookDelivery["status"], { label: string; tone: Tone }> = {
  delivered: { label: "Delivered", tone: "good" },
  pending: { label: "Waiting", tone: "warn" },
  failed: { label: "Failed", tone: "danger" },
};

function DeliveryRow({ delivery, onRetry }: { delivery: WebhookDelivery; onRetry: () => Promise<void> }) {
  const status = STATUS[delivery.status];
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-surface px-4 py-3.5">
      <span className="w-24 shrink-0">
        <StatusPill tone={status.tone} dot>
          {status.label}
        </StatusPill>
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-mono text-[13px] font-medium">{delivery.event_type}</p>
        <p className="mt-0.5 text-[13px] text-muted">
          {timeAgo(delivery.created_at)}
          {delivery.attempts > 0 && ` · ${delivery.attempts} ${delivery.attempts === 1 ? "attempt" : "attempts"}`}
          {delivery.last_status_code !== null && ` · answered ${delivery.last_status_code}`}
        </p>
        {delivery.last_error && <p className="mt-1 break-words text-[13px] text-danger">{delivery.last_error}</p>}
      </div>
      {delivery.status !== "pending" && (
        <button className={quietButton} onClick={() => void onRetry()}>
          <RotateCw size={13} aria-hidden="true" />
          Send again
        </button>
      )}
    </li>
  );
}

function EndpointPage(props: {
  endpoint: WebhookEndpoint | null;
  events: WebhooksOverview["events"];
  environments: WebhooksOverview["environments"];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { endpoint } = props;
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [description, setDescription] = useState(endpoint?.description ?? "");
  const [events, setEvents] = useState<string[]>(endpoint?.events ?? []);
  const [environmentId, setEnvironmentId] = useState(endpoint?.environment_id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set once a new endpoint exists: its signing secret, shown this one time.
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const draft = { url: url.trim(), description: description.trim() || null, events, environment_id: environmentId || null };
      if (endpoint) {
        await api.updateWebhook(endpoint.id, draft);
        props.onSaved("The endpoint was updated.");
      } else {
        setSecret((await api.createWebhook(draft)).secret);
        setBusy(false);
      }
    } catch (caught) {
      setError(caught instanceof ApiError && caught.status === 422 ? caught.message : "That could not be saved. Please try again.");
      setBusy(false);
    }
  }

  // The new endpoint's secret, over the form it was made from.
  const reveal = secret && (
    <Dialog
      title="Copy your signing secret now"
      subtitle="Your server uses it to check each delivery's signature."
      icon={<Check size={20} aria-hidden="true" />}
      onClose={() => props.onSaved("The endpoint is ready. Send a test delivery to try it.")}
      dismissable={false}
    >
      <p className="mt-6 leading-relaxed text-muted">
        This is the only time it is shown. It is stored encrypted and cannot be shown again; if you lose it, remove the endpoint
        and add it again.
      </p>
      <div className="mt-4 rounded-2xl border border-line bg-canvas p-4">
        <code className="block select-all break-all font-mono text-[13px] leading-relaxed">{secret}</code>
        <button
          type="button"
          className={`${darkPill} mt-4`}
          onClick={() =>
            void navigator.clipboard.writeText(secret).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          {copied ? "Copied" : "Copy signing secret"}
        </button>
      </div>
      <label className="mt-5 flex items-start gap-3">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-ink" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
        <span>I have copied it and stored it somewhere safe.</span>
      </label>
      <div className="mt-6 flex justify-end">
        <button
          type="button"
          disabled={!saved}
          onClick={() => props.onSaved("The endpoint is ready. Send a test delivery to try it.")}
          className={`${primaryPill} h-11 px-6`}
        >
          Done
        </button>
      </div>
    </Dialog>
  );

  return (
    <>
      <FormPage
        back={{ label: "Webhooks", onClick: props.onClose }}
        icon={Webhook}
        title={endpoint ? "Edit endpoint" : "Add an endpoint"}
        description="An address on your own server, and what it should hear about."
        onSubmit={submit}
        note="Each delivery is signed with the endpoint's secret. Internal notes are never sent."
        actions={
          <>
            <button type="button" onClick={props.onClose} disabled={busy} className={pillButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !url.trim() || events.length === 0} className={primaryPill}>
              {busy ? "Saving…" : endpoint ? "Save changes" : "Add endpoint"}
            </button>
          </>
        }
      >
        <Field label="Address" hint="Must be https and reachable from the internet.">
          <input
            autoFocus
            type="url"
            className={`${fieldClass} h-11 font-mono text-[13px]`}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://api.yourcompany.com/support-events"
            maxLength={2000}
            required
          />
        </Field>
  
        <Field label="What it is for" optional>
          <input
            className={`${fieldClass} h-11 text-[15px]`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="For example: Order system"
            maxLength={200}
          />
        </Field>
  
        <Field label="Send requests from" hint="Choose an application and environment to keep its deliveries separate.">
          <select className={`${fieldClass} h-11 text-[15px]`} value={environmentId} onChange={(event) => setEnvironmentId(event.target.value)}>
            <option value="">All customer applications and environments</option>
            {props.environments?.map((scope) => (
              <option key={scope.id} value={scope.id}>{scope.application} · {scope.name}</option>
            ))}
          </select>
        </Field>

        <fieldset>
          <legend className={FIELD_LABEL}>Send when</legend>
          <div className="quiet-scroll mt-2 max-h-80 divide-y divide-line overflow-y-auto rounded-2xl border border-line">
            {props.events.map((option) => {
              const checked = events.includes(option.type);
              return (
                <label key={option.type} className={`flex cursor-pointer items-start gap-3 px-4 py-3 transition-colors ${checked ? "bg-stage" : "hover:bg-stage"}`}>
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 accent-ink"
                    checked={checked}
                    onChange={(event) =>
                      setEvents((current) => (event.target.checked ? [...current, option.type] : current.filter((type) => type !== option.type)))
                    }
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-semibold">{option.label}</span>
                      <span className="font-mono text-xs text-muted">{option.type}</span>
                    </span>
                    <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">{option.detail}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
  
        {error && (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
            {error}
          </p>
        )}
      </FormPage>
      {reveal}
    </>
  );
}
