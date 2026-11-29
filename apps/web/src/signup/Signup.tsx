import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../lib/api.ts";
import { BRAND_NAME } from "../lib/brand.tsx";
import { fieldClass, linkClass, primaryButton, Question, secondaryButton, Shell } from "./Shell.tsx";
import { COMPANY_SIZES, signupApi, type SignupDetails, type SignupOptions } from "./signupApi.ts";

// Registration, one question at a time. Enter moves on, a choice moves on by
// itself, and nothing is sent until the last step.

const STEP_COUNT = 6;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^\+?[0-9 ()./-]{5,32}$/;
const RESEND_WAIT_SECONDS = 30;

const USE_CASES = [
  { id: "customers", title: "Support our customers", detail: "Answer questions and fix problems for the people who use your product." },
  { id: "employees", title: "Support our employees", detail: "Handle IT, HR and workplace requests from your own team." },
] as const;

/** "1000-4999" as people write it: "1,000–4,999". */
function sizeLabel(size: string): string {
  return size.replace(/\d+/g, (digits) => Number(digits).toLocaleString("en")).replace("-", "–");
}

export function Signup() {
  const [step, setStep] = useState(0);
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [phone, setPhone] = useState("");
  const [company, setCompany] = useState("");
  const [size, setSize] = useState("");
  // Two independent answers: a team may support its customers, its own employees, or both.
  const [supports, setSupports] = useState({ customers: false, employees: false });
  const useCase = supports.customers && supports.employees ? "both" : supports.customers ? "customers" : supports.employees ? "employees" : "";
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [options, setOptions] = useState<SignupOptions | null>(null);
  // Never shown to a person, so anything typed here was typed by a script.
  const [website, setWebsite] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const load = () => signupApi.options().then(setOptions, () => undefined);
    void load();
    // The form's token lasts two hours. A form left open is handed a new one well before that.
    const refresh = window.setInterval(load, 30 * 60 * 1000);
    return () => window.clearInterval(refresh);
  }, []);

  /** The token this form was handed. If it never arrived, fetch one and give it the few seconds the server expects. */
  async function formToken(): Promise<string> {
    if (options?.form_token) return options.form_token;
    const late = await signupApi.options();
    setOptions(late);
    await new Promise((resolve) => window.setTimeout(resolve, 4000));
    return late.form_token;
  }

  /** What stops the current step, or null when it can move on. */
  function problem(): string | null {
    switch (step) {
      case 0:
        return EMAIL_PATTERN.test(email.trim()) ? null : "Enter a valid email address.";
      case 1:
        return firstName.trim() && lastName.trim() ? null : "Enter your first and last name.";
      case 2:
        return !phone.trim() || PHONE_PATTERN.test(phone.trim()) ? null : "Enter a phone number, or leave it empty.";
      case 3:
        return company.trim() ? null : "Enter your company's name.";
      case 4:
        return size ? null : "Choose the closest range.";
      default:
        if (!useCase) return "Choose at least one to continue.";
        return options?.terms_url && !acceptTerms ? "Please accept the terms to continue." : null;
    }
  }

  async function submit() {
    setBusy(true);
    setError(null);
    const details: SignupDetails = {
      email: email.trim(),
      first_name: firstName.trim(),
      last_name: lastName.trim(),
      ...(phone.trim() ? { phone: phone.trim() } : {}),
      company_name: company.trim(),
      company_size: size,
      use_case: useCase as "customers" | "employees" | "both",
      accept_terms: acceptTerms,
      ...(website ? { website } : {}),
    };
    try {
      await signupApi.start({ ...details, form_token: await formToken() });
      setSent(true);
    } catch (caught) {
      setError(
        caught instanceof ApiError && caught.status === 429
          ? "Too many attempts. Please wait a minute and try again."
          : caught instanceof ApiError && caught.message
            ? caught.message
            : "Something went wrong. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  function next(event?: FormEvent) {
    event?.preventDefault();
    const blocked = problem();
    if (blocked) return setError(blocked);
    setError(null);
    if (step < STEP_COUNT - 1) setStep(step + 1);
    else void submit();
  }

  function back() {
    setError(null);
    setStep(Math.max(0, step - 1));
  }

  /** A choice answers the question, so it moves on without a second click. */
  function choose(apply: () => void) {
    apply();
    setError(null);
    window.setTimeout(() => setStep((current) => Math.min(STEP_COUNT - 1, current + 1)), 200);
  }

  if (sent) {
    return (
      <CheckEmail
        email={email.trim()}
        onChangeEmail={() => {
          setSent(false);
          setStep(0);
        }}
      />
    );
  }

  const last = step === STEP_COUNT - 1;
  return (
    <Shell
      step={{ current: step + 1, total: STEP_COUNT }}
      footer={
        <>
          Already have a workspace?{" "}
          <a href="/" className={linkClass}>
            Sign in
          </a>
        </>
      }
    >
      <form onSubmit={next} noValidate>
        {/* Out of sight and out of the tab order. People leave it empty; scripts fill in every field they find. */}
        <div aria-hidden="true" className="absolute -left-[9999px] top-auto size-px overflow-hidden">
          <label>
            Website
            <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} />
          </label>
        </div>
        {/* Keyed by step so each question eases in and takes focus. */}
        <div key={step} className="signup-step">
          {step === 0 && (
            <Question title="What's your work email?" hint="We'll send a link to confirm it. You choose a password after that.">
              <Field label="Work email" type="email" value={email} onChange={setEmail} placeholder="you@company.com" autoComplete="email" />
            </Question>
          )}
          {step === 1 && (
            <Question title="What's your name?">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="First name" value={firstName} onChange={setFirstName} autoComplete="given-name" />
                <Field label="Last name" value={lastName} onChange={setLastName} autoComplete="family-name" focus={false} />
              </div>
            </Question>
          )}
          {step === 2 && (
            <Question title={`Thanks, ${firstName.trim()}. What's a good phone number?`} hint="Optional. Only used if we need to reach you about your account.">
              <Field label="Phone number" type="tel" value={phone} onChange={setPhone} placeholder="+1 615 555 0100" autoComplete="tel" />
            </Question>
          )}
          {step === 3 && (
            <Question title="What's your company called?" hint="This becomes your workspace's name. Your customers see it on your help center.">
              <Field label="Company name" value={company} onChange={setCompany} autoComplete="organization" />
            </Question>
          )}
          {step === 4 && (
            <Question title={`How many people work at ${company.trim()}?`} hint="Choose the closest range.">
              <div role="radiogroup" aria-label="Company size" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {COMPANY_SIZES.map((option) => {
                  const selected = size === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => choose(() => setSize(option))}
                      className={`flex h-14 items-center justify-center whitespace-nowrap rounded-2xl border text-sm font-semibold tabular-nums transition ${
                        selected ? "border-ink bg-primary-soft" : "border-line bg-white hover:border-ink/40 hover:bg-canvas"
                      }`}
                    >
                      {sizeLabel(option)}
                    </button>
                  );
                })}
              </div>
            </Question>
          )}
          {step === 5 && (
            <Question title="Who will your team support?" hint="Choose one or both. You can turn the other on later.">
              <div role="group" aria-label="Who your team will support" className="space-y-2.5">
                {USE_CASES.map((option) => {
                  const selected = supports[option.id];
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="checkbox"
                      aria-checked={selected}
                      onClick={() => {
                        setSupports((current) => ({ ...current, [option.id]: !current[option.id] }));
                        setError(null);
                      }}
                      className={`flex w-full items-start gap-4 rounded-2xl border px-5 py-4 text-left transition ${
                        selected ? "border-ink bg-primary-soft" : "border-line bg-white hover:border-ink/40 hover:bg-canvas"
                      }`}
                    >
                      <span
                        aria-hidden
                        className={`mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-md border text-[11px] font-bold ${
                          selected ? "border-ink bg-ink text-white" : "border-line bg-white"
                        }`}
                      >
                        {selected && "✓"}
                      </span>
                      <span>
                        <span className="block text-[15px] font-semibold">{option.title}</span>
                        <span className="mt-0.5 block text-sm leading-relaxed text-muted">{option.detail}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {options?.terms_url && (
                <label className="mt-5 flex items-start gap-3 text-sm text-muted">
                  <input type="checkbox" checked={acceptTerms} onChange={(event) => setAcceptTerms(event.target.checked)} className="mt-0.5 h-4 w-4 accent-ink" />
                  <span>
                    I agree to the{" "}
                    <a href={options.terms_url} target="_blank" rel="noreferrer" className={linkClass}>
                      Terms
                    </a>
                    {options.privacy_url && (
                      <>
                        {" "}and the{" "}
                        <a href={options.privacy_url} target="_blank" rel="noreferrer" className={linkClass}>
                          Privacy Notice
                        </a>
                      </>
                    )}
                    .
                  </span>
                </label>
              )}
            </Question>
          )}
        </div>

        <p role="alert" className="mt-3 min-h-5 text-sm font-medium text-danger">
          {error}
        </p>

        <div className="mt-3 flex gap-2.5">
          {step > 0 && (
            <button type="button" onClick={back} className={secondaryButton}>
              Back
            </button>
          )}
          <button type="submit" disabled={busy} className={`${primaryButton} flex-1`}>
            {last ? (busy ? "Creating…" : "Create my workspace") : step === 2 && !phone.trim() ? "Skip" : "Continue"}
          </button>
        </div>
      </form>
    </Shell>
  );
}

function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
  focus?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (props.focus !== false) input.current?.focus();
  }, [props.focus]);
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium">{props.label}</span>
      <input
        ref={input}
        type={props.type ?? "text"}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        placeholder={props.placeholder}
        autoComplete={props.autoComplete}
        className={fieldClass}
      />
    </label>
  );
}

/** A soft square holding an icon, used above the heading on the "go and do this" screens. */
export function IconBadge({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden className="grid h-12 w-12 place-items-center rounded-2xl bg-primary-soft text-ink">
      {children}
    </span>
  );
}

export function MailIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
      <path d="M4 7.5l8 5.5 8-5.5" />
    </svg>
  );
}

/** After the details are sent: the person's next move is in their inbox. */
function CheckEmail({ email, onChangeEmail }: { email: string; onChangeEmail: () => void }) {
  const [wait, setWait] = useState(RESEND_WAIT_SECONDS);
  const [resent, setResent] = useState(false);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = window.setTimeout(() => setWait(wait - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [wait]);

  async function resend() {
    setWait(RESEND_WAIT_SECONDS);
    await signupApi.resend(email).catch(() => undefined);
    setResent(true);
  }

  return (
    <Shell>
      <div className="signup-step">
        <IconBadge>
          <MailIcon />
        </IconBadge>
        <h1 className="mt-6 text-[2rem] font-semibold leading-[1.15] tracking-tight">Check your email</h1>
        <p className="mt-3 text-[15px] leading-relaxed text-muted">
          We sent a link to <span className="font-semibold text-ink">{email}</span>. Open it to choose your workspace address and
          finish setting up. The link works for 24 hours.
        </p>

        <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <button type="button" disabled={wait > 0} onClick={() => void resend()} className={`${linkClass} disabled:font-medium disabled:text-muted disabled:no-underline`}>
            {wait > 0 ? `Send again in ${wait}s` : "Send the link again"}
          </button>
          <button type="button" onClick={onChangeEmail} className={linkClass}>
            Use a different email
          </button>
        </div>
        <p role="status" className="mt-3 min-h-5 text-sm font-medium text-verified">
          {resent && "Sent. Check your spam folder too."}
        </p>
      </div>
    </Shell>
  );
}
