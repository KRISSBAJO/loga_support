import { KeyRound, ShieldCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api.ts";
import { fieldClass, pillButton, primaryPill } from "../lib/ui.tsx";
import { Field, IconTile, SectionHeading } from "./SettingsKit.tsx";

// Choosing a new password. It asks for the current one, unless the person
// has just come in through a link sent to their email: that is how someone
// who forgot their password sets a new one.

export function PasswordChange() {
  const [open, setOpen] = useState(false);
  const [needsCurrent, setNeedsCurrent] = useState<boolean | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api.passwordState().then((state) => setNeedsCurrent(state.needs_current), () => setNeedsCurrent(true));
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (next !== again) return setProblem("The two new passwords are not the same.");
    setBusy(true);
    setProblem(null);
    try {
      await api.changePassword(next, needsCurrent ? current : undefined);
      setDone(true);
      setOpen(false);
      setNeedsCurrent(true);
      setCurrent("");
      setNext("");
      setAgain("");
    } catch (error) {
      setProblem(error instanceof ApiError ? error.message : "That did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="password-heading" className="border-t border-line px-7 py-6">
      <SectionHeading id="password-heading" icon={ShieldCheck} title="Password" />
      {!open && (
        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-line px-4 py-3.5">
          <IconTile icon={KeyRound} tone="plain" size="sm" />
          <div className="min-w-0 flex-1 basis-48">
            <p className="font-semibold">Your password</p>
            <p className="mt-0.5 text-[13px] leading-relaxed text-muted">
              {needsCurrent === false
                ? "You came in with a sign-in link, so you can set a new one without the old one for the next half hour."
                : "Used to sign in to the desk."}
            </p>
          </div>
          <button type="button" className={pillButton} onClick={() => (setOpen(true), setDone(false))}>
            Change password
          </button>
        </div>
      )}
      {done && (
        <p role="status" className="mt-3 rounded-2xl bg-verified-soft px-4 py-2.5 text-[13px] text-verified">
          Your password is changed. Anywhere else you were signed in has been signed out.
        </p>
      )}
      {open && (
        <form onSubmit={save} className="mt-4 space-y-4 rounded-2xl bg-stage px-5 py-5">
          {needsCurrent ? (
            <Field label="Current password">
              <input type="password" className={fieldClass} value={current} onChange={(event) => setCurrent(event.target.value)} autoComplete="current-password" required />
            </Field>
          ) : (
            <p className="text-[13px] leading-relaxed text-muted">You came in with a sign-in link, so the old password is not needed.</p>
          )}
          <Field label="New password, at least 10 characters">
            <input type="password" className={fieldClass} value={next} onChange={(event) => setNext(event.target.value)} autoComplete="new-password" minLength={10} maxLength={200} required />
          </Field>
          <Field label="New password again">
            <input type="password" className={fieldClass} value={again} onChange={(event) => setAgain(event.target.value)} autoComplete="new-password" minLength={10} maxLength={200} required />
          </Field>
          {needsCurrent && <p className="text-[13px] leading-relaxed text-muted">Forgotten it? Sign out, choose "Email me a sign-in link", and come back here within half an hour.</p>}
          {problem && (
            <p role="alert" className="rounded-2xl bg-danger-soft px-4 py-2.5 text-[13px] text-danger">
              {problem}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button type="button" className={pillButton} onClick={() => (setOpen(false), setProblem(null))}>
              Cancel
            </button>
            <button type="submit" className={primaryPill} disabled={busy || next.length < 10 || !again || (needsCurrent === true && !current)}>
              Save new password
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
