import { Bell, Mail } from "lucide-react";
import { useEffect, useState } from "react";
import { Loading } from "../components/Loading.tsx";
import { NotifyControls } from "../components/NotifyControls.tsx";
import { PasswordChange } from "../components/PasswordChange.tsx";
import { IconTile, SectionHeading, ToggleRow } from "../components/SettingsKit.tsx";
import { api, type StaffPreferences } from "../lib/api.ts";
import { pillButton, Switch } from "../lib/ui.tsx";

const CHOICES: { key: keyof StaffPreferences; label: string; detail: string }[] = [
  { key: "notify_assigned", label: "A ticket is assigned to me", detail: "When a teammate hands you a ticket. Not when you take one yourself." },
  { key: "notify_customer_reply", label: "A customer replies on my ticket", detail: "When the customer answers a ticket you own." },
  { key: "notify_mentions", label: "A teammate mentions me on a ticket", detail: "Mentions always appear in Activity. This also sends an email." },
  { key: "notify_due_soon", label: "A reply on my ticket is due soon", detail: "A warning before the target is missed, if your workspace has set one." },
];

/** The signed-in agent's own notifications: on their devices, and by email. Saved as each thing is changed. */
export function Preferences({ onClose }: { onClose: () => void }) {
  const [preferences, setPreferences] = useState<StaffPreferences | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.preferences().then(setPreferences, () => setFailed(true));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function change(key: keyof StaffPreferences, value: boolean) {
    if (!preferences) return;
    const next = { ...preferences, [key]: value };
    setPreferences(next);
    setFailed(false);
    api.savePreferences(next).catch(() => {
      setPreferences(preferences);
      setFailed(true);
    });
  }

  // A dialog in the settings pages' style: a header with an icon tile, ruled
  // bands (devices, what notifies, quiet, text, summary, email, password), and
  // a footer. Only the body scrolls.
  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-ink/40 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="preferences-title"
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-3xl border border-line bg-surface text-sm shadow-lift"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start gap-4 px-7 pb-6 pt-7">
          <IconTile icon={Bell} tone="ink" />
          <div className="min-w-0">
            <h2 id="preferences-title" className="text-xl font-semibold tracking-tight">
              Notifications
            </h2>
            <p className="mt-1 text-[14px] leading-relaxed text-muted">These are your own. They do not affect your teammates.</p>
          </div>
        </header>

        <div className="quiet-scroll min-h-0 flex-1 overflow-y-auto">
          <NotifyControls />

          <section aria-labelledby="preferences-email" className="border-t border-line px-7 py-6">
            <SectionHeading id="preferences-email" icon={Mail} title="Email me when" />
            <div className="mt-4">
              {preferences === null && !failed && <Loading />}
              {preferences &&
                CHOICES.map((choice) => (
                  <ToggleRow key={choice.key} title={choice.label} control={<Switch label={choice.label} checked={preferences[choice.key]} onChange={(on) => change(choice.key, on)} />}>
                    {choice.detail}
                  </ToggleRow>
                ))}
              {failed && (
                <p role="alert" className="mt-4 rounded-2xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">
                  That could not be saved. Please try again.
                </p>
              )}
            </div>
          </section>

          <PasswordChange />
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-t border-line bg-canvas/60 px-7 py-4">
          <p className="text-xs leading-relaxed text-muted">Each change is saved as you make it.</p>
          <button onClick={onClose} className={pillButton}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
