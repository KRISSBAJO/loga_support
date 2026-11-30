import { toast } from "../../lib/toast.tsx";
import { Loading } from "../../components/Loading.tsx";
import { ArrowUpRight, Check, Copy, Pencil, Plus, RefreshCw, RotateCw, Send, Webhook } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Dialog } from "../../components/Dialog.tsx";
import { Eyebrow, PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type Me, type WebhookDelivery, type WebhookEndpoint, type WebhooksOverview } from "../../lib/api.ts";
import { timeAgo } from "../../lib/time.ts";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton, Switch } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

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

  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Webhooks">
        Tell your own systems when something happens to a request. Each delivery is signed, so your server can check it really
        came from here. Internal notes are never sent.
      </PageHeading>

      {editing && overview && (
        <EndpointDialog
          endpoint={editing === "new" ? null : editing}
          events={overview.events}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            setNotice(message);
            void load();
          }}
        />
      )}

      {overview === null && <Loading />}

      {overview && (
        <div className="space-y-6">
          <section className={`${CARD} flex flex-wrap items-center justify-between gap-4 px-6 py-5 sm:px-7`}>
            <div className="min-w-0 flex-1 basis-72">
              <h2 className="text-lg font-medium tracking-tight">How deliveries work</h2>
              <p className="mt-1 leading-relaxed text-muted">
                We send a POST with a JSON body to your address and expect a 2xx answer within 10 seconds. Anything else is tried
                again, eight times over about an hour and a half.{" "}
                <a href="/docs#webhooks" target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-ink underline underline-offset-2">
                  Verifying the signature
                  <ArrowUpRight size={13} aria-hidden="true" />
                </a>
              </p>
            </div>
            <button className={primaryPill} onClick={() => setEditing("new")}>
              <Plus size={15} aria-hidden="true" />
              Add endpoint
            </button>
          </section>

          {overview.endpoints.length === 0 && (
            <p className="rounded-2xl border border-dashed border-line-strong px-5 py-14 text-center text-muted">
              No endpoints yet. Add the address of a server of yours that should hear about requests.
            </p>
          )}

          {overview.endpoints.map((endpoint) => (
            <section key={endpoint.id} className={CARD}>
              <header className="flex flex-wrap items-start gap-x-4 gap-y-3 px-6 py-5 sm:px-7">
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-sunken">
                  <Webhook size={18} aria-hidden="true" />
                </span>
                <div className="min-w-0 flex-1 basis-64">
                  <p className="break-all font-mono text-[13px] font-medium">{endpoint.url}</p>
                  <p className="mt-1 text-xs text-muted">
                    {endpoint.description ? `${endpoint.description} · ` : ""}
                    {endpoint.enabled ? "On" : "Turned off: nothing new is sent"}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {endpoint.events.map((event) => (
                      <span key={event} className="rounded-full bg-sunken px-2.5 py-1 font-mono text-xs">
                        {event}
                      </span>
                    ))}
                  </div>
                </div>
                <Switch
                  checked={endpoint.enabled}
                  label={`Send deliveries to ${endpoint.url}`}
                  onChange={(enabled) => void act(() => api.updateWebhook(endpoint.id, { enabled }))}
                />
              </header>

              <div className="flex flex-wrap items-center gap-2 border-t border-line px-6 py-3 sm:px-7">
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

              <div className="border-t border-line px-6 py-5 sm:px-7">
                <div className="flex items-center justify-between gap-3">
                  <Eyebrow>Recent deliveries</Eyebrow>
                  <button className={quietButton} onClick={() => void load()}>
                    <RefreshCw size={13} aria-hidden="true" />
                    Refresh
                  </button>
                </div>
                {endpoint.deliveries.length === 0 ? (
                  <p className="mt-3 text-muted">Nothing has been sent yet.</p>
                ) : (
                  <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
                    {endpoint.deliveries.map((delivery) => (
                      <DeliveryRow
                        key={delivery.id}
                        delivery={delivery}
                        onRetry={() => act(() => api.retryWebhookDelivery(delivery.id), "The delivery is being sent again.")}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

const STATUS = {
  delivered: { label: "Delivered", dot: "bg-verified", text: "text-verified" },
  pending: { label: "Waiting", dot: "bg-note-ink", text: "text-note-ink" },
  failed: { label: "Failed", dot: "bg-danger", text: "text-danger" },
};

function DeliveryRow({ delivery, onRetry }: { delivery: WebhookDelivery; onRetry: () => Promise<void> }) {
  const status = STATUS[delivery.status];
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
      <span className={`inline-flex w-24 shrink-0 items-center gap-1.5 text-xs font-semibold ${status.text}`}>
        <span className={`size-1.5 rounded-full ${status.dot}`} aria-hidden="true" />
        {status.label}
      </span>
      <div className="min-w-0 flex-1 basis-48">
        <p className="font-mono text-[13px]">{delivery.event_type}</p>
        <p className="text-xs text-muted">
          {timeAgo(delivery.created_at)}
          {delivery.attempts > 0 && ` · ${delivery.attempts} ${delivery.attempts === 1 ? "attempt" : "attempts"}`}
          {delivery.last_status_code !== null && ` · answered ${delivery.last_status_code}`}
        </p>
        {delivery.last_error && <p className="mt-1 break-words text-xs text-danger">{delivery.last_error}</p>}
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

function EndpointDialog(props: {
  endpoint: WebhookEndpoint | null;
  events: WebhooksOverview["events"];
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { endpoint } = props;
  const [url, setUrl] = useState(endpoint?.url ?? "");
  const [description, setDescription] = useState(endpoint?.description ?? "");
  const [events, setEvents] = useState<string[]>(endpoint?.events ?? []);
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
      const draft = { url: url.trim(), description: description.trim() || null, events };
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

  if (secret) {
    return (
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
  }

  return (
    <Dialog
      title={endpoint ? "Edit endpoint" : "Add an endpoint"}
      subtitle="An address on your own server, and what it should hear about."
      icon={<Webhook size={20} aria-hidden="true" />}
      onClose={props.onClose}
      dismissable={!busy}
    >
      <form onSubmit={submit}>
        <label className="mt-6 block font-medium">
          Address
          <input
            autoFocus
            type="url"
            className={`${fieldClass} mt-2 h-12 font-mono text-[13px] font-normal`}
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://api.yourcompany.com/support-events"
            maxLength={2000}
            required
          />
        </label>
        <p className="mt-2 text-xs text-muted">Must be https and reachable from the internet.</p>

        <label className="mt-5 block font-medium">
          What it is for <span className="font-normal text-muted">(optional)</span>
          <input
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="For example: Order system"
            maxLength={200}
          />
        </label>

        <fieldset className="mt-5">
          <legend className="font-medium">Send when</legend>
          <div className="quiet-scroll mt-2 max-h-64 space-y-1 overflow-y-auto rounded-xl border border-line p-1.5">
            {props.events.map((option) => {
              const checked = events.includes(option.type);
              return (
                <label key={option.type} className={`flex cursor-pointer items-start gap-3 rounded-lg px-2.5 py-2.5 ${checked ? "bg-canvas" : "hover:bg-canvas"}`}>
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-ink"
                    checked={checked}
                    onChange={(event) =>
                      setEvents((current) => (event.target.checked ? [...current, option.type] : current.filter((type) => type !== option.type)))
                    }
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-medium">{option.label}</span>
                      <span className="font-mono text-xs text-muted">{option.type}</span>
                    </span>
                    <span className="mt-0.5 block leading-relaxed text-muted">{option.detail}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
            {error}
          </p>
        )}
        <div className="mt-7 flex justify-end gap-2">
          <button type="button" onClick={props.onClose} disabled={busy} className={`${pillButton} h-11 px-5`}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !url.trim() || events.length === 0} className={`${primaryPill} h-11 px-6`}>
            {busy ? "Saving…" : endpoint ? "Save changes" : "Add endpoint"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
