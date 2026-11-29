import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type WorkspaceChoices } from "../lib/api.ts";
import { BRAND_NAME } from "../lib/brand.tsx";
import { IconBadge, MailIcon } from "../signup/Signup.tsx";
import { fieldClass, linkClass, primaryButton, Question, Shell } from "../signup/Shell.tsx";

// Sign-in, one thing at a time: email, then password. Nobody types a workspace
// name: with one workspace you go straight in, with several you pick from a
// list once you have proved who you are. "Email me a link" signs in without a
// password, and is also the way back in for someone who forgot theirs.

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

type Stage = "email" | "password" | "workspaces" | "link-sent";

export function SignIn({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [stage, setStage] = useState<Stage>("email");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [workspaces, setWorkspaces] = useState<WorkspaceChoices["workspaces"]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // Each stage puts the cursor where the next keystroke belongs.
  useEffect(() => {
    input.current?.focus();
  }, [stage]);

  function failure(caught: unknown): string {
    if (caught instanceof ApiError && caught.status === 429) return "Too many attempts. Please wait a minute and try again.";
    if (caught instanceof ApiError && caught.message) return caught.message;
    return "Could not reach the server. Please try again.";
  }

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    if (!EMAIL_PATTERN.test(email.trim())) return setError("Enter a valid email address.");
    setError(null);
    setStage("password");
  }

  async function signIn(workspace?: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.signIn(email.trim(), password, workspace);
      if (result?.workspaces) {
        setWorkspaces(result.workspaces);
        setStage("workspaces");
      } else {
        await onSignedIn();
      }
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }

  async function emailLink() {
    setBusy(true);
    setError(null);
    try {
      await api.requestSignInLink(email.trim());
      setStage("link-sent");
    } catch (caught) {
      setError(failure(caught));
    } finally {
      setBusy(false);
    }
  }

  const startOver = () => {
    setPassword("");
    setError(null);
    setStage("email");
  };

  const footer = (
    <>
      New here?{" "}
      <a href="/signup" className={linkClass}>
        Create a workspace
      </a>
    </>
  );

  if (stage === "link-sent") {
    return (
      <Shell footer={footer}>
        <div className="signup-step">
          <IconBadge>
            <MailIcon />
          </IconBadge>
          <h1 className="mt-6 text-[2rem] font-semibold leading-[1.15] tracking-tight">Check your email</h1>
          <p className="mt-3 text-[15px] leading-relaxed text-muted">
            If <span className="font-semibold text-ink">{email.trim()}</span> has an account, a sign-in link is on its way. It works
            once and expires in 15 minutes.
          </p>
          <button type="button" onClick={startOver} className={`${linkClass} mt-8 text-sm`}>
            Back to sign in
          </button>
        </div>
      </Shell>
    );
  }

  if (stage === "workspaces") {
    return (
      <Shell footer={footer}>
        <div className="signup-step">
          <Question title="Which workspace?" hint={`${email.trim()} belongs to more than one.`}>
            <WorkspaceList workspaces={workspaces} disabled={busy} onChoose={(slug) => void signIn(slug)} />
          </Question>
          <p role="alert" className="mt-3 min-h-5 text-sm font-medium text-danger">
            {error}
          </p>
        </div>
      </Shell>
    );
  }

  if (stage === "password") {
    return (
      <Shell footer={footer}>
        <form
          className="signup-step"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (!password) return setError("Enter your password.");
            void signIn();
          }}
        >
          <Question title="Enter your password">
            {/* Lets a password manager match the saved login to this step. */}
            <input type="email" name="username" autoComplete="username" value={email.trim()} readOnly hidden />
            <p className="mb-5 flex items-center justify-between gap-3 rounded-2xl bg-sunken px-4 py-3 text-sm">
              <span className="truncate font-medium">{email.trim()}</span>
              <button type="button" onClick={startOver} className={`${linkClass} shrink-0`}>
                Change
              </button>
            </p>
            <label className="block">
              <span className="mb-1.5 block text-sm font-medium">Password</span>
              <input
                ref={input}
                type="password"
                name="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
                className={fieldClass}
              />
            </label>
          </Question>
          <p role="alert" className="mt-3 min-h-5 text-sm font-medium text-danger">
            {error}
          </p>
          <button type="submit" disabled={busy} className={`${primaryButton} mt-3 w-full`}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
          <p className="mt-6 text-center text-sm text-muted">
            Forgot it, or prefer not to type it?{" "}
            <button type="button" disabled={busy} onClick={() => void emailLink()} className={linkClass}>
              Email me a sign-in link
            </button>
          </p>
        </form>
      </Shell>
    );
  }

  return (
    <Shell footer={footer}>
      <form className="signup-step" noValidate onSubmit={submitEmail}>
        <Question title={`Sign in to ${BRAND_NAME}`} hint="Enter the email you use for your workspace.">
          <label className="block">
            <span className="mb-1.5 block text-sm font-medium">Work email</span>
            <input
              ref={input}
              type="email"
              name="username"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@company.com"
              autoComplete="username"
              className={fieldClass}
            />
          </label>
        </Question>
        <p role="alert" className="mt-3 min-h-5 text-sm font-medium text-danger">
          {error}
        </p>
        <button type="submit" className={`${primaryButton} mt-3 w-full`}>
          Continue
        </button>
      </form>
    </Shell>
  );
}

/** The workspaces someone belongs to, each one click from being signed in. */
export function WorkspaceList(props: {
  workspaces: WorkspaceChoices["workspaces"];
  disabled: boolean;
  onChoose: (slug: string) => void;
}) {
  return (
    <ul className="space-y-2.5">
      {props.workspaces.map((workspace) => (
        <li key={workspace.slug}>
          <button
            type="button"
            disabled={props.disabled}
            onClick={() => props.onChoose(workspace.slug)}
            className="flex w-full items-center gap-4 rounded-2xl border border-line bg-white px-4 py-3.5 text-left transition hover:border-ink/40 hover:bg-canvas disabled:opacity-60"
          >
            <span aria-hidden className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-ink text-sm font-bold text-white">
              {workspace.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold">{workspace.name}</span>
              <span className="block truncate text-sm text-muted">{workspace.slug}</span>
            </span>
            <span aria-hidden className="text-muted">→</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
