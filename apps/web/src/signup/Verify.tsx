import { useEffect, useState, type FormEvent } from "react";
import { ApiError } from "../lib/api.ts";
import { fieldClass, primaryButton, Shell } from "./Shell.tsx";
import { signupApi, type VerifiedSignup } from "./signupApi.ts";
import { DESK_HOME } from "../lib/deskHome.ts";

// Where the emailed link lands. The link proves the address; this screen asks
// for the two things only the person can decide: the workspace's address and
// their password.

// The token arrives in the URL fragment and must be read exactly once, before
// it is removed from the address bar, whatever React does with effects.
let linkToken: string | null | undefined;
function takeToken(): string | null {
  if (linkToken === undefined) {
    linkToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
  }
  return linkToken;
}

type Availability = { state: "idle" | "checking" | "available" } | { state: "unavailable"; reason: string };

export function Verify() {
  const [token] = useState(takeToken);
  const [signup, setSignup] = useState<VerifiedSignup | null>(null);
  const [expired, setExpired] = useState(false);
  const [domain, setDomain] = useState("");
  const [slug, setSlug] = useState("");
  const [availability, setAvailability] = useState<Availability>({ state: "idle" });
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return setExpired(true);
    signupApi.verify(token).then(
      (verified) => {
        setSignup(verified);
        setSlug(verified.suggested_slug);
      },
      () => setExpired(true),
    );
    signupApi.options().then((options) => setDomain(options.help_center_domain), () => undefined);
  }, [token]);

  // Check the address a moment after typing stops.
  useEffect(() => {
    if (slug.length < 3) return setAvailability({ state: "idle" });
    setAvailability({ state: "checking" });
    const timer = window.setTimeout(() => {
      signupApi.address(slug).then(
        (result) =>
          setAvailability(
            result.available
              ? { state: "available" }
              : { state: "unavailable", reason: result.problem ?? "That address is already taken." },
          ),
        () => setAvailability({ state: "idle" }),
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [slug]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!token || !signup) return;
    if (availability.state === "unavailable") return setError(availability.reason);
    if (slug.length < 3) return setError("Choose an address of at least 3 characters.");
    if (signup.needs_password && password.length < 10) return setError("Use at least 10 characters for your password.");
    setBusy(true);
    setError(null);
    try {
      await signupApi.complete(token, slug, signup.needs_password ? password : undefined);
      // Signed in: load the desk for the new workspace.
      window.location.assign(DESK_HOME);
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === "signup_link_expired") setExpired(true);
      else setError(caught instanceof ApiError && caught.message ? caught.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  if (expired) {
    return (
      <Shell>
        <h1 className="text-[2rem] font-semibold leading-[1.15] tracking-tight">This link can't be used</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          It has expired, was already used, or was opened from a copy that lost part of the address. Open the latest email we sent
          you, or start again.
        </p>
        <a href="/signup" className={`${primaryButton} mt-8`}>
          Start again
        </a>
      </Shell>
    );
  }

  if (!signup) {
    return (
      <Shell>
        <p className="text-muted">Confirming your email…</p>
      </Shell>
    );
  }

  return (
    <Shell>
      <form onSubmit={submit} noValidate className="signup-step">
        <p className="inline-flex items-center gap-2 rounded-full bg-verified-soft px-3 py-1 text-xs font-semibold text-verified">
          <span aria-hidden>✓</span> {signup.email} confirmed
        </p>
        <h1 className="mt-5 text-balance text-[2rem] font-semibold leading-[1.15] tracking-tight">
          Last step, {signup.first_name}. Choose an address for {signup.company_name}.
        </h1>

        <label className="mt-8 block">
          <span className="mb-1.5 block text-sm font-medium">Workspace address</span>
          <input
            autoFocus
            value={slug}
            onChange={(event) => setSlug(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40))}
            placeholder="your-company"
            autoCapitalize="none"
            spellCheck={false}
            className={fieldClass}
          />
        </label>
        <p className="mt-2 min-h-10 text-sm text-muted">
          {slug.length >= 3 && domain && (
            <>
              Your help center: <span className="font-semibold text-ink">{slug}.{domain}</span>
              <br />
            </>
          )}
          {availability.state === "checking" && "Checking…"}
          {availability.state === "available" && <span className="font-medium text-verified">Available</span>}
          {availability.state === "unavailable" && <span className="font-medium text-danger">{availability.reason}</span>}
        </p>

        {signup.needs_password ? (
          <label className="mt-4 block">
            <span className="mb-1.5 flex items-baseline justify-between text-sm font-medium">
              Password
              <button type="button" onClick={() => setShowPassword(!showPassword)} className="text-xs font-medium text-muted hover:text-ink">
                {showPassword ? "Hide" : "Show"}
              </button>
            </span>
            <input
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
              className={fieldClass}
            />
            <span className="mt-2 block text-sm text-muted">At least 10 characters.</span>
          </label>
        ) : (
          <p className="mt-4 rounded-2xl bg-sunken px-4 py-3 text-sm leading-relaxed text-muted">
            You already have an account with this email. Use your existing password to sign in to this workspace.
          </p>
        )}

        <p role="alert" className="mt-3 min-h-5 text-sm text-danger">
          {error}
        </p>
        <button type="submit" disabled={busy} className={`${primaryButton} mt-2 w-full`}>
          {busy ? "Creating your workspace…" : "Open my workspace"}
        </button>
      </form>
    </Shell>
  );
}
