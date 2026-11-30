import { BellRing, Clock3, Globe2, Laptop, Mail, MessageSquareText, MonitorSmartphone, Smartphone, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError, type NotificationSettings, type PushKind, type TextRoute } from "../lib/api.ts";
import { disablePush, enablePush, pushPermission, PushRefused, pushSupported, thisDevice } from "../lib/push.ts";
import { clockTime } from "../lib/time.ts";
import { fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { Loading } from "./Loading.tsx";
import { FIELD_LABEL, IconTile, SectionHeading, StatusPill, ToggleRow } from "./SettingsKit.tsx";

// Where and when the desk may interrupt me: this browser and my phone, a
// pause, quiet hours, which things are worth a notification, and a summary
// by email. Each change is saved as it is made.
//
// Each part is a ruled band of the notifications dialog (pages/Preferences.tsx),
// in the settings pages' style: a small icon heading in quiet capitals, then
// settings as ToggleRows.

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

/** One ruled band of the dialog. */
const BAND ="border-t border-line px-7 py-6";
const NOTE = "mt-3 text-[13px] leading-relaxed text-muted";
const SELECT = `${fieldClass} h-9 w-auto py-0 text-[13px] font-medium`;

/**
 * The kit's Switch (lib/ui.tsx) cannot be disabled, and a setting the
 * workspace has decided must show as on and fixed. Same look, with a disabled state.
 */
function Toggle(props: { checked: boolean; label: string; disabled?: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${props.checked ? "bg-primary" : "bg-line-strong"}`}
    >
      <span className={`absolute left-1 top-1 size-5 rounded-full shadow-sm transition-transform ${props.checked ? "translate-x-5 bg-on-primary" : "bg-white"}`} />
    </button>
  );
}

function Band({ id, icon, title, children }: { id: string; icon: typeof BellRing; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={BAND}>
      <SectionHeading id={id} icon={icon} title={title} />
      <div className="mt-4">{children}</div>
    </section>
  );
}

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

  if (!settings) {
    return (
      <div className={BAND}>
        {problem ? (
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
            {problem}
          </p>
        ) : (
          <Loading />
        )}
      </div>
    );
  }

  const mine = thisDevice();
  const here = settings.devices.some((device) => device.id === mine);
  const key = settings.push.web_public_key;
  const saveQuiet = () =>
    quiet.from && quiet.to && quiet.from !== quiet.to && (quiet.from !== settings.quiet_from || quiet.to !== settings.quiet_to) && void save({ quiet_from: quiet.from, quiet_to: quiet.to });

  const device = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const zones = (() => {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    return [...new Set([device, settings.timezone, ...(settings.my_timezone ? [settings.my_timezone] : []), ...all])].sort();
  })();
  const nice = (zone: string) => zone.replace(/_/g, " ");

  return (
    <>
      <Band id="notify-clock" icon={Globe2} title="Your time zone">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 flex-1 basis-60 text-[13px] leading-relaxed text-muted">
            {settings.my_timezone ? (
              <>Your calendar, quiet hours and morning summary follow <span className="font-semibold text-ink">{nice(settings.my_timezone)}</span>. The desk keeps {nice(settings.timezone)} for working hours.</>
            ) : (
              <>You follow the desk's clock, {nice(settings.timezone)}.{device !== settings.timezone ? ` This device is on ${nice(device)}.` : ""}</>
            )}
          </p>
          <select
            aria-label="Your time zone"
            className={SELECT}
            disabled={busy}
            value={settings.my_timezone ?? ""}
            onChange={(event) => void save({ my_timezone: event.target.value || null })}
          >
            <option value="">Same as the desk ({nice(settings.timezone)})</option>
            {device !== settings.timezone && <option value={device}>This device: {nice(device)}</option>}
            <optgroup label="All time zones">
              {zones.map((zone) => (
                <option key={zone} value={zone}>
                  {nice(zone)}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
      </Band>

      <Band id="notify-devices" icon={MonitorSmartphone} title="Notify me on">
        {settings.devices.length > 0 && (
          <ul className="divide-y divide-line overflow-hidden rounded-2xl border border-line">
            {settings.devices.map((device) => (
              <li key={device.id} className="flex items-center gap-3.5 px-4 py-3.5">
                <IconTile icon={device.kind === "expo" ? Smartphone : Laptop} tone="plain" size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate font-semibold">{device.label ?? (device.kind === "expo" ? "Phone" : "Browser")}</span>
                    {device.id === mine && <StatusPill tone="primary">This browser</StatusPill>}
                  </span>
                  <span className="mt-0.5 block text-[13px] text-muted">{device.last_sent_at ? `Last notified ${clockTime(device.last_sent_at)}` : "Nothing sent to it yet"}</span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  className={`${quietButton} hover:text-danger`}
                  aria-label={`Remove ${device.label ?? "this device"}`}
                  onClick={() => void run(async () => (await disablePush(device.id), await reload()))}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {((!here && key && pushSupported() && pushPermission() !== "denied") || settings.devices.length > 0) && (
          <div className={`flex flex-wrap items-center gap-2 ${settings.devices.length > 0 ? "mt-4" : ""}`}>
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
        )}
        {!here && !key && <p className={NOTE}>Browser notifications have not been set up on this server yet. The mobile app can still be notified.</p>}
        {!here && key && !pushSupported() && <p className={NOTE}>This browser cannot show notifications from a website. On an iPhone or iPad, add the desk to the home screen first.</p>}
        {!here && key && pushSupported() && pushPermission() === "denied" && (
          <p className={NOTE}>Notifications are blocked for this site. Allow them in the browser's site settings to turn them on here.</p>
        )}
        <p className={NOTE}>A notification says what happened and where. What was written is only ever shown in the desk.</p>
        {said && (
          <p role="status" className="mt-3 rounded-2xl bg-primary-soft px-4 py-2.5 text-[13px] text-primary-ink">
            {said}
          </p>
        )}
      </Band>

      <Band id="notify-kinds" icon={BellRing} title="Notify me when">
        <div>
          {KINDS.map((kind) => {
            const mandatory = settings.workspace.mandatory_kinds.includes(kind.key);
            return (
              <ToggleRow
                key={kind.key}
                title={kind.label}
                control={
                  <Toggle
                    label={kind.label}
                    checked={settings.push_kinds.includes(kind.key) || mandatory}
                    disabled={mandatory}
                    onChange={(on) => void save({ push_kinds: on ? [...settings.push_kinds, kind.key] : settings.push_kinds.filter((entry) => entry !== kind.key) })}
                  />
                }
              >
                {mandatory && "Always on in this workspace"}
              </ToggleRow>
            );
          })}
        </div>
        <p className={NOTE}>Everything still appears in Activity. A channel can be set to mentions only, or muted, from the channel itself.</p>
      </Band>

      <Band id="notify-quiet" icon={Clock3} title="Quiet">
        <div>
          {settings.dnd_now && settings.dnd_until ? (
            <ToggleRow
              title={`Paused until ${clockTime(settings.dnd_until)}`}
              control={
                <button type="button" disabled={busy} className={pillButton} onClick={() => void save({ dnd_minutes: 0 })}>
                  Resume now
                </button>
              }
            >
              Nothing reaches you until then, except what you let through below.
            </ToggleRow>
          ) : (
            <ToggleRow
              title="Pause notifications"
              control={
                <select
                  aria-label="Pause notifications for"
                  className={SELECT}
                  value=""
                  disabled={busy}
                  onChange={(event) => event.target.value && void save({ dnd_minutes: Number(event.target.value) })}
                >
                  <option value="">Choose…</option>
                  {PAUSES.map(([minutes, label]) => (
                    <option key={minutes} value={minutes}>
                      {label}
                    </option>
                  ))}
                </select>
              }
            >
              For a while, from now.
            </ToggleRow>
          )}
          <ToggleRow
            title="Quiet hours every day"
            control={
              <Toggle
                label="Quiet hours every day"
                checked={settings.quiet_from !== null}
                onChange={(on) => void save(on ? { quiet_from: quiet.from, quiet_to: quiet.to } : { quiet_from: null, quiet_to: null })}
              />
            }
          >
            By your clock ({nice(settings.clock)}).{settings.quiet_now ? " It is quiet now." : ""}
            {settings.quiet_from !== null && (
              <span className="mt-3 flex flex-wrap items-center gap-3 text-ink">
                <label className="flex items-center gap-2">
                  <span className="text-muted">From</span>
                  <input type="time" className={`${SELECT} tabular-nums`} value={quiet.from} onChange={(event) => setQuiet({ ...quiet, from: event.target.value })} onBlur={saveQuiet} />
                </label>
                <label className="flex items-center gap-2">
                  <span className="text-muted">to</span>
                  <input type="time" className={`${SELECT} tabular-nums`} value={quiet.to} onChange={(event) => setQuiet({ ...quiet, to: event.target.value })} onBlur={saveQuiet} />
                </label>
              </span>
            )}
          </ToggleRow>
          <ToggleRow
            title="Let escalations through anyway"
            control={
              <Toggle
                label="Let escalations through anyway"
                checked={settings.urgent_breaks_quiet || settings.workspace.urgent_always_breaks}
                disabled={settings.workspace.urgent_always_breaks}
                onChange={(on) => void save({ urgent_breaks_quiet: on })}
              />
            }
          >
            {settings.workspace.urgent_always_breaks ? "Your workspace has decided that an escalation always gets through." : "An escalation still notifies you while paused or in quiet hours."}
          </ToggleRow>
        </div>
      </Band>

      {(settings.text_available.sms || settings.text_available.whatsapp) && settings.workspace.text_allowed && (
        <Band id="notify-text" icon={MessageSquareText} title="Text me">
          {phoneStep === "none" && !settings.phone && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-dashed border-line-strong px-5 py-4">
              <p className="min-w-0 flex-1 basis-56 text-[13px] leading-relaxed text-muted">For when a notification is not enough: a text message to your phone when you are paged.</p>
              <button type="button" className={pillButton} onClick={() => setPhoneStep("number")}>
                Add my phone number
              </button>
            </div>
          )}
          {phoneStep === "number" && (
            <form
              className="rounded-2xl bg-stage px-5 py-4"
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
              <label className="block">
                <span className={FIELD_LABEL}>Your number, with its country code</span>
                <input type="tel" className={`${fieldClass} mt-2`} value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+234 801 234 5678" autoComplete="tel" required />
              </label>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button type="button" className={pillButton} onClick={() => setPhoneStep("none")}>
                  Cancel
                </button>
                <button type="submit" className={primaryPill} disabled={busy || !phone.trim()}>
                  Send me a code
                </button>
              </div>
            </form>
          )}
          {phoneStep === "code" && (
            <form
              className="rounded-2xl bg-stage px-5 py-4"
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  took(await api.confirmPhone(code));
                  setPhoneStep("none");
                  setSaid("Your number is confirmed. Choose below how to be texted.");
                });
              }}
            >
              <label className="block">
                <span className={FIELD_LABEL}>The six figures sent to {phone}</span>
                <input
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  maxLength={6}
                  className={`${fieldClass} mt-2 w-40 text-center font-semibold tracking-[0.3em]`}
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))}
                  autoComplete="one-time-code"
                  required
                />
              </label>
              <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                <button type="button" className={pillButton} onClick={() => setPhoneStep("number")}>
                  Change number
                </button>
                <button type="submit" className={primaryPill} disabled={busy || code.length !== 6}>
                  Confirm
                </button>
              </div>
            </form>
          )}
          {phoneStep === "none" && settings.phone && (
            <>
              <div className="flex flex-wrap items-center gap-3.5 rounded-2xl border border-line px-4 py-3.5">
                <IconTile icon={Smartphone} tone="plain" size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold tabular-nums">{settings.phone}</span>
                    {settings.phone_verified ? <StatusPill tone="good" dot>Confirmed</StatusPill> : <StatusPill tone="warn">Not confirmed</StatusPill>}
                  </span>
                </span>
                <span className="flex items-center gap-1.5">
                  {!settings.phone_verified && (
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
                  <button type="button" disabled={busy} className={`${quietButton} hover:text-danger`} onClick={() => void run(async () => took(await api.removePhone()))}>
                    Remove
                  </button>
                </span>
              </div>
              {settings.phone_verified && (
                <>
                  <div className="mt-4">
                    <ToggleRow
                      title="Text me by"
                      control={
                        <select aria-label="Text me by" className={SELECT} value={settings.text_route} disabled={busy} onChange={(event) => void save({ text_route: event.target.value as TextRoute })}>
                          <option value="off">Nothing: do not text me</option>
                          {settings.text_available.sms && <option value="sms">SMS</option>}
                          {settings.text_available.whatsapp && <option value="whatsapp">WhatsApp</option>}
                        </select>
                      }
                    />
                    {settings.text_route !== "off" &&
                      KINDS.map((kind) => (
                        <ToggleRow
                          key={kind.key}
                          title={kind.label}
                          control={
                            <Toggle
                              label={kind.label}
                              checked={settings.text_kinds.includes(kind.key)}
                              onChange={(on) => void save({ text_kinds: on ? [...settings.text_kinds, kind.key] : settings.text_kinds.filter((entry) => entry !== kind.key) })}
                            />
                          }
                        />
                      ))}
                  </div>
                  <p className={NOTE}>A text respects your pause and quiet hours, the same as a notification. Most people keep it to escalations.</p>
                </>
              )}
            </>
          )}
        </Band>
      )}

      <Band id="notify-digest" icon={Mail} title="Summary by email">
        <ToggleRow
          title="Email me what is still unread"
          control={
            <select
              aria-label="Email me what is still unread"
              className={SELECT}
              value={settings.digest}
              disabled={busy}
              onChange={(event) => void save({ digest: event.target.value as NotificationSettings["digest"] })}
            >
              <option value="off">Never</option>
              <option value="daily">Each morning</option>
              <option value="weekly">Each Monday</option>
            </select>
          }
        >
          Counts and a link, at eight in the morning. Nothing is sent when nothing is waiting.
        </ToggleRow>
      </Band>

      {problem && (
        <div className={BAND}>
          <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-3 text-[13px] text-danger">
            {problem}
          </p>
        </div>
      )}
    </>
  );
}
