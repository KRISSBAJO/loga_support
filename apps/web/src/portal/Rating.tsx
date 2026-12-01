import { Angry, Frown, Laugh, Meh, Smile, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Brand } from "../lib/api.ts";
import { applyBrand } from "../lib/brandColor.ts";
import { BRAND_NAME } from "../lib/brand.tsx";
import { initialsOf } from "../lib/ui.tsx";
import { portalApi, type CustomerRating, type Score } from "./portalApi.ts";
import { t } from "./strings.ts";

// "How did we do?": five faces, then an optional comment. The same card sits
// on a resolved request in the help center and on the page the email's links
// open, where no sign-in is needed.

const FACES: { score: Score; icon: LucideIcon }[] = [
  { score: 1, icon: Angry },
  { score: 2, icon: Frown },
  { score: 3, icon: Meh },
  { score: 4, icon: Smile },
  { score: 5, icon: Laugh },
];

const label = (score: Score) => t(`rate.score.${score}`);

export function RatingCard({ rating, save }: {
  rating: CustomerRating;
  save: (input: { score: Score; comment?: string | null }) => Promise<CustomerRating>;
}) {
  const [current, setCurrent] = useState(rating);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState(rating.comment ?? "");
  const [editing, setEditing] = useState(false);
  const [commentSaved, setCommentSaved] = useState(false);

  // A newer copy from the server (the request page refreshes) wins, unless we are mid-change.
  // Only a new copy counts: our own saves already updated `current`.
  const busy = useRef({ saving, editing });
  busy.current = { saving, editing };
  useEffect(() => {
    if (!busy.current.saving && !busy.current.editing) setCurrent(rating);
  }, [rating]);

  async function run(input: { score: Score; comment?: string | null }) {
    setSaving(true);
    setFailed(false);
    try {
      const saved = await save(input);
      setCurrent(saved);
      return saved;
    } catch {
      setFailed(true);
      return null;
    } finally {
      setSaving(false);
    }
  }

  if (!current.open && current.score === null) {
    return <p className="rounded-2xl bg-canvas px-5 py-4 leading-relaxed text-muted">{t("rate.closed")}</p>;
  }

  const showComment = current.score !== null && current.open && (editing || current.comment === null);
  return (
    <section aria-labelledby="rate-title" className="rounded-[1.75rem] border border-line bg-surface px-5 py-6 shadow-card sm:px-7">
      <h2 id="rate-title" className="text-xl font-medium tracking-[-0.02em]">{t("rate.title")}</h2>
      <p className="mt-1 text-muted">
        {current.score === null ? t("rate.intro", { reference: current.reference }) : t("rate.thanks", { label: label(current.score) })}
      </p>

      <div role="radiogroup" aria-label={t("rate.title")} className="mt-5 grid grid-cols-5 gap-2">
        {FACES.map(({ score, icon: Icon }) => {
          const chosen = current.score === score;
          return (
            <button
              key={score}
              type="button"
              role="radio"
              aria-checked={chosen}
              disabled={saving || !current.open}
              onClick={() => void run({ score })}
              className={`flex flex-col items-center gap-1.5 rounded-2xl border px-1 py-3 text-xs font-semibold transition-colors disabled:cursor-default ${
                chosen ? "border-ink bg-ink text-white" : "border-line-strong text-ink hover:bg-canvas disabled:opacity-60"
              }`}
            >
              <Icon size={24} strokeWidth={1.75} aria-hidden="true" />
              <span>{label(score)}</span>
            </button>
          );
        })}
      </div>
      {current.score !== null && current.open && <p className="mt-3 text-xs text-muted">{t("rate.change")}</p>}

      {showComment && (
        <form
          className="mt-5"
          onSubmit={(event) => {
            event.preventDefault();
            void run({ score: current.score!, comment: draft.trim() || null }).then((saved) => {
              if (saved) {
                setEditing(false);
                setCommentSaved(true);
              }
            });
          }}
        >
          <label htmlFor="rate-comment" className="text-sm font-semibold">{t("rate.comment.label")}</label>
          <textarea
            id="rate-comment"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={2000}
            rows={3}
            placeholder={t("rate.comment.placeholder")}
            className="mt-2 block w-full resize-y rounded-2xl border border-line-strong bg-surface px-4 py-3 text-[15px] leading-relaxed outline-none transition-colors placeholder:text-muted focus:border-ink"
          />
          <button
            type="submit"
            disabled={saving || !draft.trim()}
            className="mt-3 inline-flex h-10 items-center rounded-full bg-primary px-5 font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50"
          >
            {saving ? t("rate.saving") : t("rate.comment.send")}
          </button>
        </form>
      )}

      {current.comment !== null && !editing && (
        <div className="mt-5 rounded-2xl bg-canvas px-4 py-3">
          {commentSaved && <p className="mb-1 text-xs font-semibold text-verified">{t("rate.comment.saved")}</p>}
          <p className="whitespace-pre-wrap leading-relaxed">{current.comment}</p>
          {current.open && (
            <button type="button" onClick={() => { setDraft(current.comment ?? ""); setEditing(true); setCommentSaved(false); }} className="mt-2 text-xs font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
              {t("rate.comment.edit")}
            </button>
          )}
        </div>
      )}

      {failed && (
        <p role="alert" className="mt-3 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">{t("common.error")}</p>
      )}
    </section>
  );
}

type PageState =
  | { status: "loading" }
  | { status: "invalid" }
  | { status: "ready"; rating: CustomerRating; token: string };

// Read once, before anything renders: the token leaves the address bar at once.
const fromEmail = (() => {
  if (window.location.pathname !== "/rate") return { token: null, score: null };
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const token = fragment.get("rating");
  const score = Number(fragment.get("score"));
  if (token) window.history.replaceState(null, "", window.location.pathname);
  return { token, score: score >= 1 && score <= 5 ? (score as Score) : null };
})();

/** The page the email's links open: /rate#rating=<token>&score=<1-5>. */
export function RatePage() {
  const [state, setState] = useState<PageState>({ status: "loading" });
  const [workspace, setWorkspace] = useState<{ name: string; brand: Brand } | null>(null);

  useEffect(() => {
    void portalApi.info().then((info) => {
      setWorkspace(info.workspace);
      applyBrand(info.workspace.brand.color);
    }).catch(() => undefined);
    const token = fromEmail.token;
    if (!token) {
      setState({ status: "invalid" });
      return;
    }
    void (async () => {
      try {
        let rating = await portalApi.ratingByLink(token);
        // The click in the email is the answer: record it straight away.
        if (fromEmail.score && rating.open && rating.score !== fromEmail.score) {
          rating = await portalApi.rateByLink(token, { score: fromEmail.score });
        }
        setState({ status: "ready", rating, token });
      } catch {
        setState({ status: "invalid" });
      }
    })();
  }, []);

  return (
    <div className="flex min-h-full flex-col bg-surface">
      <header className="mx-auto flex w-full max-w-2xl items-center gap-3 px-5 py-5">
        {workspace?.brand.logo_url ? (
          <img src={workspace.brand.logo_url} alt="" className="h-10 w-auto max-w-36 rounded-lg object-contain" />
        ) : (
          <span className="grid size-10 place-items-center rounded-xl bg-ink text-sm font-semibold tracking-tight text-white">{initialsOf(workspace?.name ?? "")}</span>
        )}
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold leading-tight tracking-tight">{workspace?.name ?? ""}</span>
          <span className="mt-0.5 block text-xs text-muted">{t("brand.helpCenter")}</span>
        </span>
      </header>
      <main className="mx-auto w-full max-w-2xl flex-1 px-5 pb-16 pt-4 text-sm">
        {state.status === "loading" && <p className="text-muted">{t("common.loading")}</p>}
        {state.status === "invalid" && <p className="rounded-2xl bg-canvas px-5 py-4 leading-relaxed text-muted">{t("rate.invalid")}</p>}
        {state.status === "ready" && (
          <>
            <p className="mb-3 font-mono text-xs text-muted">{state.rating.reference} · {state.rating.subject}</p>
            <RatingCard rating={state.rating} save={(input) => portalApi.rateByLink(state.token, input)} />
            <a href={`/requests/${state.rating.reference}`} className="mt-6 inline-block text-sm font-medium text-muted underline-offset-2 hover:text-ink hover:underline">
              {t("rate.open")}
            </a>
          </>
        )}
      </main>
      <footer className="pb-8 text-center font-mono text-[11px] uppercase tracking-[0.14em] text-muted">{t("brand.poweredBy", { brand: BRAND_NAME })}</footer>
    </div>
  );
}
