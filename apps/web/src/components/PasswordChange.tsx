import { KeyRound } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api.ts";
import { fieldClass, pillButton, primaryPill } from "../lib/ui.tsx";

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
    <section aria-labelledby="password-heading" className="mt-6">
      <h3 id="password-heading" className="text-[13px] font-semibold uppercase tracking-wide text-muted">
        Password
      </h3>
      {!open && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <button type="button" className={pillButton} onClick={() => (setOpen(true), setDone(false))}>
            <KeyRound size={14} aria-hidden="true" />
            Change password
          </button>
          {needsCurrent === false && <span className="text-[13px] text-muted">You came in with a sign-in link, so you can set a new one without the old one for the next half hour.</span>}
        </div>
      )}
      {done && (
        <p role="status" className="mt-2 rounded-lg bg-primary-soft px-3 py-2 text-[13px] text-primary-ink">
          Your password is changed. Anywhere else you were signed in has been signed out.
        </p>
      )}
      {open && (
        <form onSubmit={save} className="mt-2 space-y-3">
          {needsCurrent ? (
            <label className="block">
              <span className="block text-[13px] text-muted">Current password</span>
              <input type="password" className={`${fieldClass} mt-1 py-1.5`} value={current} onChange={(event) => setCurrent(event.target.value)} autoComplete="current-password" required />
            </label>
          ) : (
            <p className="text-[13px] text-muted">You came in with a sign-in link, so the old password is not needed.</p>
          )}
          <label className="block">
            <span className="block text-[13px] text-muted">New password, at least 10 characters</span>
            <input type="password" className={`${fieldClass} mt-1 py-1.5`} value={next} onChange={(event) => setNext(event.target.value)} autoComplete="new-password" minLength={10} maxLength={200} required />
          </label>
          <label className="block">
            <span className="block text-[13px] text-muted">New password again</span>
            <input type="password" className={`${fieldClass} mt-1 py-1.5`} value={again} onChange={(event) => setAgain(event.target.value)} autoComplete="new-password" minLength={10} maxLength={200} required />
          </label>
          {needsCurrent && <p className="text-[13px] text-muted">Forgotten it? Sign out, choose "Email me a sign-in link", and come back here within half an hour.</p>}
          {problem && (
            <p role="alert" className="rounded-lg bg-danger-soft px-3 py-2 text-[13px] text-danger">
              {problem}
            </p>
          )}
          <div className="flex gap-2">
            <button type="submit" className={primaryPill} disabled={busy || next.length < 10 || !again || (needsCurrent === true && !current)}>
              Save new password
            </button>
            <button type="button" className={pillButton} onClick={() => (setOpen(false), setProblem(null))}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
