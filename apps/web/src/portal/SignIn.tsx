import { MailCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { fieldClass, primaryButton } from "../signup/Shell.tsx";
import { portalApi } from "./portalApi.ts";
import { t, type StringKey } from "./strings.ts";

export function SignIn({ workspaceName, notice }: { workspaceName: string; notice: StringKey | null }) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(false);
    try {
      await portalApi.requestSignInLink(email.trim());
      setSent(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mx-auto max-w-md pt-[8vh]">
      <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-muted">
        {workspaceName} / {t("brand.helpCenter")}
      </p>
      <h1 className="mt-4 text-balance text-[2rem] font-semibold leading-[1.15] tracking-tight">{t("signIn.title")}</h1>
      {notice && <p className="mt-5 rounded-2xl bg-note px-4 py-3 text-[15px] leading-relaxed text-note-ink">{t(notice)}</p>}

      {sent ? (
        <p role="status" className="mt-6 flex items-start gap-3 rounded-2xl bg-verified-soft px-4 py-4 text-[15px] leading-relaxed text-verified">
          <MailCheck size={20} className="mt-0.5 shrink-0" aria-hidden="true" />
          {t("signIn.sent")}
        </p>
      ) : (
        <form onSubmit={submit}>
          <p className="mt-2.5 text-[15px] leading-relaxed text-muted">{t("signIn.body", { workspace: workspaceName })}</p>
          <label className="mt-8 block text-sm font-medium">
            {t("signIn.email")}
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={`${fieldClass} mt-2`}
              placeholder="you@example.com"
              required
            />
          </label>
          {error && (
            <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
              {t("common.error")}
            </p>
          )}
          <button type="submit" disabled={busy} className={`${primaryButton} mt-5 w-full`}>
            {t("signIn.submit")}
          </button>
        </form>
      )}
    </section>
  );
}
