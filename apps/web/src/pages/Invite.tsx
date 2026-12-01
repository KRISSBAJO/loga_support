import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type InvitationInfo } from "../lib/api.ts";
import { fieldClass, primaryButton, Question, Shell } from "../signup/Shell.tsx";
import { DESK_HOME } from "../lib/deskHome.ts";

// Where an emailed invitation lands. The person sees which workspace they are
// joining and as what, says what to call them, and is signed in.

// The token arrives in the URL fragment and is read exactly once, before it is
// removed from the address bar, whatever React does with effects.
let linkToken: string | null | undefined;
function takeToken(): string | null {
  if (linkToken === undefined) {
    linkToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
  }
  return linkToken;
}

let lookup: Promise<InvitationInfo> | null = null;

export function Invite() {
  const [token] = useState(takeToken);
  const [invitation, setInvitation] = useState<InvitationInfo | null>(null);
  const [closed, setClosed] = useState(false);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return setClosed(true);
    lookup ??= api.lookupInvitation(token);
    lookup.then((found) => {
      setInvitation(found);
      // Invited by name: start the form with it. They can change it.
      if (found.name) setName((current) => current || found.name!);
    }, () => setClosed(true));
  }, [token]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token || !invitation) return;
    setBusy(true);
    setError(null);
    try {
      await api.acceptInvitation(token, name.trim(), invitation.needs_password ? password : undefined);
      // Signed in: load the desk.
      window.location.assign(DESK_HOME);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) setClosed(true);
      else setError(caught instanceof ApiError && caught.status !== 400 && caught.message ? caught.message : "Please check the details and try again.");
      setBusy(false);
    }
  }

  if (closed) {
    return (
      <Shell>
        <h1 className="text-[2rem] font-semibold leading-[1.15] tracking-tight">This invitation can't be used</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          It has expired, was withdrawn, or was already accepted. Ask the person who invited you to send a new one.
        </p>
        <a href="/" className={`${primaryButton} mt-8`}>
          Go to sign in
        </a>
      </Shell>
    );
  }

  if (!invitation) {
    return (
      <Shell>
        <p className="text-[15px] text-muted">Checking your invitation…</p>
      </Shell>
    );
  }

  const tooShort = invitation.needs_password && password.length < 10;
  return (
    <Shell>
      <div className="signup-step">
        <Question
          title={`Join ${invitation.workspace.name}`}
          hint={`You were invited as ${invitation.role === "admin" ? "an administrator" : "an agent"}, using ${invitation.email}.`}
        >
          <form onSubmit={submit}>
            <label className="block text-sm font-medium">
              Your name
              <input
                autoFocus
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className={`${fieldClass} mt-2`}
                placeholder="As your customers and teammates will see it"
                maxLength={80}
                required
              />
            </label>

            {invitation.needs_password ? (
              <label className="mt-5 block text-sm font-medium">
                Choose a password
                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className={`${fieldClass} mt-2`}
                  minLength={10}
                  required
                />
                <span className="mt-2 block text-xs font-normal text-muted">At least 10 characters.</span>
              </label>
            ) : (
              <p className="mt-5 rounded-2xl bg-canvas px-4 py-3 text-sm leading-relaxed text-muted">
                You already have an account with this address, so you will keep signing in with the same password.
              </p>
            )}

            {error && (
              <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-sm text-danger">
                {error}
              </p>
            )}
            <button type="submit" disabled={busy || !name.trim() || tooShort} className={`${primaryButton} mt-6 w-full`}>
              {busy ? "Joining…" : `Join ${invitation.workspace.name}`}
            </button>
          </form>
        </Question>
      </div>
    </Shell>
  );
}
