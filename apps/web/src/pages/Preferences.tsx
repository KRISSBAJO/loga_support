import { useEffect, useState } from "react";
import { Loading } from "../components/Loading.tsx";
import { api, type StaffPreferences } from "../lib/api.ts";

const CHOICES: { key: keyof StaffPreferences; label: string; detail: string }[] = [
  { key: "notify_assigned", label: "A ticket is assigned to me", detail: "When a teammate hands you a ticket. Not when you take one yourself." },
  { key: "notify_customer_reply", label: "A customer replies on my ticket", detail: "When the customer answers a ticket you own." },
  { key: "notify_mentions", label: "A teammate mentions me on a ticket", detail: "Mentions always appear in Activity. This also sends an email." },
  { key: "notify_due_soon", label: "A reply on my ticket is due soon", detail: "A warning before the target is missed, if your workspace has set one." },
];

/** The signed-in agent's own email notifications. Saved as each box is changed. */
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

  return (
    <div className="fixed inset-0 z-20 grid place-items-center bg-ink/30 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="preferences-title"
        className="w-full max-w-md rounded-3xl border border-line bg-surface p-7 shadow-lift"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="preferences-title" className="text-xl font-medium tracking-tight">
          Email me when
        </h2>
        <p className="mt-1 text-muted">These are your own notifications. They do not affect your teammates.</p>

        {preferences === null && !failed && <Loading />}
        {preferences && (
          <ul className="mt-5 space-y-4">
            {CHOICES.map((choice) => (
              <li key={choice.key}>
                <label className="flex items-start gap-3">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 accent-ink"
                    checked={preferences[choice.key]}
                    onChange={(event) => change(choice.key, event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium">{choice.label}</span>
                    <span className="block text-muted">{choice.detail}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {failed && (
          <p role="alert" className="mt-4 rounded-lg bg-danger-soft px-3 py-2 text-danger">
            That could not be saved. Please try again.
          </p>
        )}

        <div className="mt-6 text-right">
          <button onClick={onClose} className="rounded-full border border-line-strong bg-surface px-4 py-2 font-medium transition-colors hover:bg-canvas">
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
