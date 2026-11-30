import { BellRing, Laptop, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { api, ApiError, type NotificationSettings, type PushKind, type TextRoute } from "../lib/api.ts";
import { disablePush, enablePush, pushPermission, PushRefused, pushSupported, thisDevice } from "../lib/push.ts";
import { clockTime } from "../lib/time.ts";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { Loading } from "./Loading.tsx";

// Where and when the desk may interrupt me: this browser and my phone, a
// pause, quiet hours, which things are worth a notification, and a summary
// by email. Each change is saved as it is made.

const KINDS: { key: PushKind; label: string }[] = [
  { key: "mention", label: "Someone mentions me" },
  { key: "reply", label: "A reply in a conversation I am in" },
  { key: "assigned", label: "Something is handed to me" },
  { key: "escalation", label: "An escalation" },
  { key: "reminder", label: "A reminder I set" },
];
const PAUSES: [number, string][] = [
  [30, "30 minutes"],
  [60, "1 hour"],
  [240, "4 hours"],
  [720, "12 hours"],
  [1440, "24 hours"],
];
const heading = "text-[13px] font-semibold uppercase tracking-wide text-muted";
const check = "mt-0.5 h-4 w-4 accent-ink";

export function NotifyControls() {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [quiet, setQuiet] = useState<{ from: string; to: string }>({ from: "22:00", to: "07:00" });
  // Adding a number: nothing, typing the number, or typing the code that was sent to it.
  const [phoneStep, setPhoneStep] = useState<"none" | "number" | "code">("none");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");

  const explain = (error: unknown) => setProblem(error instanceof ApiError || error instanceof PushRefused ? error.message : "That did not work. Please try again.");
  const took = (next: NotificationSettings) => {
    setSettings(next);
    if (next.quiet_from && next.quiet_to) setQuiet({ from: next.quiet_from, to: next.quiet_to });
  };
  useEffect(() => {
    api.notificationSettings().then(took, explain);
  }, []);

  async function run(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem(null);
    setSaid(null);
    try {
      await work();
    } catch (error) {
      explain(error);
    } finally {
      setBusy(false);
    }
  }
  const save = (change: Parameters<typeof api.saveNotificationSettings>[0]) => run(async () => took(await api.saveNotificationSettings(change)));
  const reload = async () => took(await api.notificationSettings());

  if (!settings) return problem ? <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-danger">{problem}</p> : <Loading />;

  const mine = thisDevice();
  const here = settings.devices.some((device) => device.id === mine);
  const key = settings.push.web_public_key;

  return (
    <div className="mt-5 space-y-6">
      <section aria-labelledby="notify-devices">
        <h3 id="notify-devices" className={heading}>
          Notify me on
        </h3>
        {settings.devices.length > 0 && (
          <ul className="mt-2 divide-y divide-line rounded-2xl border border-line">
            {settings.devices.map((device) => (
              <li key={device.id} className="flex items-center gap-3 px-3.5 py-2.5">
                {device.kind === "expo" ? <Smartphone size={16} className="shrink-0 text-muted" aria-hidden="true" /> : <Laptop size={16} className="shrink-0 text-muted" aria-hidden="true" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">
                    {device.label ?? (device.kind === "expo" ? "Phone" : "Browser")}
                    {device.id === mine && <span className="ml-2 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary-ink">This browser</span>}
                  </span>
                  <span className="block text-[13px] text-muted">{device.last_sent_at ? `Last notified ${clockTime(device.last_sent_at)}` : "Nothing sent to it yet"}</span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  className={quietButton}
                  aria-label={`Remove ${device.label ?? "this device"}`}
                  onClick={() => void run(async () => (await disablePush(device.id), await reload()))}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!here && key && pushSupported() && pushPermission() !== "denied" && (
            <button type="button" disabled={busy} className={primaryPill} onClick={() => void run(async () => (await enablePush(key), await reload()))}>
              <BellRing size={14} aria-hidden="true" />
              Turn on in this browser
            </button>
          )}
          {settings.devices.length > 0 && (
            <button
              type="button"
              disabled={busy}
              className={pillButton}
              onClick={() =>
                void run(async () => {
                  const result = await api.testNotification();
                  await reload();
                  const failed = result.deliveries.find((delivery) => delivery.status === "failed");
                  if (failed) setProblem(failed.reason ?? "A device refused it.");
                  else setSaid(`Sent to ${result.sent} ${result.sent === 1 ? "device" : "devices"}. It should appear in a moment.`);
                })
              }
            >
              Send a test
            </button>
          )}
        </div>
        {!here && !key && <p className="mt-2 text-[13px] text-muted">Browser notifications have not been set up on this server yet. The mobile app can still be notified.</p>}
        {!here && key && !pushSupported() && <p className="mt-2 text-[13px] text-muted">This browser cannot show notifications from a website. On an iPhone or iPad, add the desk to the home screen first.</p>}
        {!here && key && pushSupported() && pushPermission() === "denied" && (
          <p className="mt-2 text-[13px] text-muted">Notifications are blocked for this site. Allow them in the browser's site settings to turn them on here.</p>
        )}
        <p className="mt-2 text-[13px] text-muted">A notification says what happened and where. What was written is only ever shown in the desk.</p>
        {said && <p role="status" className="mt-2 rounded-lg bg-primary-soft px-3 py-2 text-[13px] text-primary-ink">{said}</p>}
      </section>

      <section aria-labelledby="notify-kinds">
        <h3 id="notify-kinds" className={heading}>
          Notify me when
        </h3>
        <ul className="mt-2 space-y-2">
          {KINDS.map((kind) => (
            <li key={kind.key}>
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  className={check}
                  checked={settings.push_kinds.includes(kind.key) || settings.workspace.mandatory_kinds.includes(kind.key)}
                  disabled={settings.workspace.mandatory_kinds.includes(kind.key)}
                  onChange={(event) => void save({ push_kinds: event.target.checked ? [...settings.push_kinds, kind.key] : settings.push_kinds.filter((entry) => entry !== kind.key) })}
                />
                <span>
                  {kind.label}
                  {settings.workspace.mandatory_kinds.includes(kind.key) && <span className="ml-2 text-[13px] text-muted">Always on in this workspace</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-[13px] text-muted">Everything still appears in Activity. A channel can be set to mentions only, or muted, from the channel itself.</p>
      </section>

      <section aria-labelledby="notify-quiet">
        <h3 id="notify-quiet" className={heading}>
          Quiet
        </h3>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {settings.dnd_now && settings.dnd_until ? (
            <>
              <span className="font-medium">Paused until {clockTime(settings.dnd_until)}</span>
              <button type="button" disabled={busy} className={pillButton} onClick={() => void save({ dnd_minutes: 0 })}>
                Resume now
              </button>
            </>
          ) : (
            <label className="flex items-center gap-2">
              <span className="whitespace-nowrap">Pause notifications for</span>
              <select className={`${fieldClass} w-auto py-1.5`} value="" disabled={busy} onChange={(event) => event.target.value && void save({ dnd_minutes: Number(event.target.value) })}>
                <option value="">Choose…</option>
                {PAUSES.map(([minutes, label]) => (
                  <option key={minutes} value={minutes}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label className="mt-3 flex items-start gap-3">
          <input
            type="checkbox"
            className={check}
            checked={settings.quiet_from !== null}
            onChange={(event) => void save(event.target.checked ? { quiet_from: quiet.from, quiet_to: quiet.to } : { quiet_from: null, quiet_to: null })}
          />
          <span>
            <span className="block">Quiet hours every day</span>
            <span className="block text-[13px] text-muted">By your workspace's clock ({settings.timezone}).{settings.quiet_now ? " It is quiet now." : ""}</span>
          </span>
        </label>
        {settings.quiet_from !== null && (
          <div className="mt-2 flex items-center gap-2 pl-7">
            <label className="flex items-center gap-2">
              <span className="text-muted">From</span>
              <input
                type="time"
                className={`${fieldClass} w-auto py-1.5`}
                value={quiet.from}
                onChange={(event) => setQuiet({ ...quiet, from: event.target.value })}
                onBlur={() => quiet.from && quiet.to && quiet.from !== quiet.to && (quiet.from !== settings.quiet_from || quiet.to !== settings.quiet_to) && void save({ quiet_from: quiet.from, quiet_to: quiet.to })}
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="text-muted">to</span>
              <input
                type="time"
                className={`${fieldClass} w-auto py-1.5`}
                value={quiet.to}
                onChange={(event) => setQuiet({ ...quiet, to: event.target.value })}
                onBlur={() => quiet.from && quiet.to && quiet.from !== quiet.to && (quiet.from !== settings.quiet_from || quiet.to !== settings.quiet_to) && void save({ quiet_from: quiet.from, quiet_to: quiet.to })}
              />
            </label>
          </div>
        )}
        <label className="mt-3 flex items-start gap-3">
          <input
            type="checkbox"
            className={check}
            checked={settings.urgent_breaks_quiet || settings.workspace.urgent_always_breaks}
            disabled={settings.workspace.urgent_always_breaks}
            onChange={(event) => void save({ urgent_breaks_quiet: event.target.checked })}
          />
          <span>
            <span className="block">Let escalations through anyway</span>
            <span className="block text-[13px] text-muted">
              {settings.workspace.urgent_always_breaks ? "Your workspace has decided that an escalation always gets through." : "An escalation still notifies you while paused or in quiet hours."}
            </span>
          </span>
        </label>
      </section>

      {(settings.text_available.sms || settings.text_available.whatsapp) && settings.workspace.text_allowed && (
        <section aria-labelledby="notify-text">
          <h3 id="notify-text" className={heading}>
            Text me
          </h3>
          {phoneStep === "none" && !settings.phone && (
            <>
              <p className="mt-2 text-[13px] text-muted">For when a notification is not enough: a text message to your phone when you are paged.</p>
              <button type="button" className={`${pillButton} mt-2`} onClick={() => setPhoneStep("number")}>
                Add my phone number
              </button>
            </>
          )}
          {phoneStep === "number" && (
            <form
              className="mt-2 flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const sent = await api.sendPhoneCode(phone);
                  setPhone(sent.phone);
                  setCode("");
                  setPhoneStep("code");
                  setSaid(`A code was sent to ${sent.phone} by ${sent.sent_by === "sms" ? "SMS" : "WhatsApp"}.`);
                });
              }}
            >
              <label className="min-w-0 flex-1 basis-52">
                <span className="block text-[13px] text-muted">Your number, with its country code</span>
                <input type="tel" className={`${fieldClass} mt-1 py-1.5`} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+234 801 234 5678" autoComplete="tel" required />
              </label>
              <button type="submit" className={primaryPill} disabled={busy || !phone.trim()}>
                Send me a code
              </button>
              <button type="button" className={quietButton} onClick={() => setPhoneStep("none")}>
                Cancel
              </button>
            </form>
          )}
          {phoneStep === "code" && (
            <form
              className="mt-2 flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  took(await api.confirmPhone(code));
                  setPhoneStep("none");
                  setSaid("Your number is confirmed. Choose below how to be texted.");
                });
              }}
            >
              <label>
                <span className="block text-[13px] text-muted">The six figures sent to {phone}</span>
                <input inputMode="numeric" pattern="[0-9]{6}" maxLength={6} className={`${fieldClass} mt-1 w-36 py-1.5 tracking-widest`} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} autoComplete="one-time-code" required />
              </label>
              <button type="submit" className={primaryPill} disabled={busy || code.length !== 6}>
                Confirm
              </button>
              <button type="button" className={quietButton} onClick={() => setPhoneStep("number")}>
                Change number
              </button>
            </form>
          )}
          {phoneStep === "none" && settings.phone && (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="font-medium">{settings.phone}</span>
                {settings.phone_verified ? (
                  <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary-ink">Confirmed</span>
                ) : (
                  <button
                    type="button"
                    className={pillButton}
                    onClick={() => {
                      setPhone(settings.phone ?? "");
                      setPhoneStep("number");
                    }}
                  >
                    Confirm it
                  </button>
                )}
                <button type="button" disabled={busy} className={quietButton} onClick={() => void run(async () => took(await api.removePhone()))}>
                  Remove
                </button>
              </div>
              {settings.phone_verified && (
                <>
                  <label className="mt-3 flex flex-wrap items-center gap-2">
                    <span>Text me by</span>
                    <select className={`${fieldClass} w-auto py-1.5`} value={settings.text_route} disabled={busy} onChange={(event) => void save({ text_route: event.target.value as TextRoute })}>
                      <option value="off">Nothing: do not text me</option>
                      {settings.text_available.sms && <option value="sms">SMS</option>}
                      {settings.text_available.whatsapp && <option value="whatsapp">WhatsApp</option>}
                    </select>
                  </label>
                  {settings.text_route !== "off" && (
                    <ul className="mt-2 space-y-2">
                      {KINDS.map((kind) => (
                        <li key={kind.key}>
                          <label className="flex items-start gap-3">
                            <input
                              type="checkbox"
                              className={check}
                              checked={settings.text_kinds.includes(kind.key)}
                              onChange={(event) => void save({ text_kinds: event.target.checked ? [...settings.text_kinds, kind.key] : settings.text_kinds.filter((entry) => entry !== kind.key) })}
                            />
                            <span>{kind.label}</span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-[13px] text-muted">A text respects your pause and quiet hours, the same as a notification. Most people keep it to escalations.</p>
                </>
              )}
            </>
          )}
        </section>
      )}

      <section aria-labelledby="notify-digest">
        <h3 id="notify-digest" className={heading}>
          Summary by email
        </h3>
        <label className="mt-2 flex flex-wrap items-center gap-2">
          <span>Email me what is still unread</span>
          <select className={`${fieldClass} w-auto py-1.5`} value={settings.digest} disabled={busy} onChange={(event) => void save({ digest: event.target.value as NotificationSettings["digest"] })}>
            <option value="off">Never</option>
            <option value="daily">Each morning</option>
            <option value="weekly">Each Monday</option>
          </select>
        </label>
        <p className="mt-2 text-[13px] text-muted">Counts and a link, at eight in the morning. Nothing is sent when nothing is waiting.</p>
      </section>

      {problem && (
        <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}
