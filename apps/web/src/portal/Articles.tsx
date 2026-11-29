import { ArrowLeft, BookOpen, ChevronRight, Search, ThumbsDown, ThumbsUp } from "lucide-react";
import { useEffect, useState } from "react";
import { Dialog } from "../components/Dialog.tsx";
import { ApiError } from "../lib/api.ts";
import { ArticleText } from "../lib/articleText.tsx";
import { portalApi, type PortalArticle, type PortalArticleSummary } from "./portalApi.ts";
import { t } from "./strings.ts";

// Articles in the help center and the employee portal: a shelf to browse and
// search, suggestions while someone writes a request, and the article itself.

const eyebrow = "font-mono text-[11px] uppercase tracking-[0.14em]";

/** Runs a search a moment after typing stops. Null while there is nothing to look for. */
function useArticleSearch(text: string, minimum: number): PortalArticleSummary[] | null {
  const [found, setFound] = useState<PortalArticleSummary[] | null>(null);
  const query = text.trim();
  useEffect(() => {
    if (query.length < minimum) {
      setFound(null);
      return;
    }
    let current = true;
    const timer = window.setTimeout(() => {
      portalApi.articles(query).then(
        (result) => current && setFound(result.articles),
        () => current && setFound(null),
      );
    }, 300);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [query, minimum]);
  return found;
}

function ArticleRow({ article, onOpen }: { article: PortalArticleSummary; onOpen: (slug: string) => void }) {
  return (
    <button
      onClick={() => onOpen(article.slug)}
      className="group flex w-full items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left transition-[border-color,box-shadow] hover:border-line-strong hover:shadow-card"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold leading-snug tracking-tight">{article.title}</span>
        {article.excerpt && <span className="mt-0.5 block truncate text-muted">{article.excerpt}</span>}
      </span>
      <ChevronRight size={18} className="shrink-0 text-line-strong transition-colors group-hover:text-ink" aria-hidden="true" />
    </button>
  );
}

/** Find an answer: a search box over the published articles. Shows nothing until the team has published one. */
export function ArticleShelf({ onOpen }: { onOpen: (slug: string) => void }) {
  const [all, setAll] = useState<PortalArticleSummary[]>([]);
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const found = useArticleSearch(search, 2);

  useEffect(() => {
    portalApi.articles().then(
      (result) => setAll(result.articles),
      () => setAll([]),
    );
  }, []);

  if (all.length === 0) return null;
  const listed = found ?? (showAll ? all : all.slice(0, 4));

  return (
    <section className="mt-6 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-stage">
            <BookOpen size={18} aria-hidden="true" />
          </span>
          <h2 className="text-2xl font-medium tracking-tight">{t("articles.title")}</h2>
        </div>
        <label className="relative w-full sm:w-72">
          <span className="sr-only">{t("articles.search")}</span>
          <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
          <input
            type="search"
            className="h-11 w-full rounded-full border border-line bg-surface pl-10 pr-4 text-[15px] transition-colors placeholder:text-muted/70"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("articles.search")}
          />
        </label>
      </div>

      {listed.length === 0 ? (
        <p className="mt-5 text-muted">{t("articles.none")}</p>
      ) : (
        <ul className="mt-5 grid gap-2 sm:grid-cols-2">
          {listed.map((article) => (
            <li key={article.slug} className="min-w-0">
              <ArticleRow article={article} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      )}
      {!found && all.length > 4 && (
        <button onClick={() => setShowAll(!showAll)} className="mt-4 text-sm font-medium text-primary-ink underline-offset-2 hover:underline">
          {showAll ? t("articles.fewer") : t("articles.all", { count: String(all.length) })}
        </button>
      )}
    </section>
  );
}

/**
 * While someone writes what their request is about: articles that may already
 * answer it. One opens over the form, so what they have typed is not lost.
 */
export function ArticleSuggestions({ text }: { text: string }) {
  const found = useArticleSearch(text, 4);
  const [reading, setReading] = useState<PortalArticle | null>(null);
  if (!found || found.length === 0) return null;
  return (
    <div className="mt-3 rounded-2xl bg-canvas p-4" aria-live="polite">
      <p className={`${eyebrow} text-muted`}>{t("articles.suggested")}</p>
      <ul className="mt-2 space-y-1">
        {found.slice(0, 3).map((article) => (
          <li key={article.slug}>
            <button
              type="button"
              onClick={() => void portalApi.article(article.slug).then(setReading, () => undefined)}
              className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-left font-medium text-primary-ink hover:underline"
            >
              <BookOpen size={14} className="shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate">{article.title}</span>
            </button>
          </li>
        ))}
      </ul>
      {reading && (
        <Dialog title={reading.title} icon={<BookOpen size={20} aria-hidden="true" />} onClose={() => setReading(null)}>
          <div className="quiet-scroll mt-6 max-h-[55vh] overflow-y-auto pr-1">
            <ArticleText text={reading.body} />
          </div>
          <div className="mt-6 flex justify-end">
            <button type="button" onClick={() => setReading(null)} className="inline-flex h-10 items-center rounded-full border border-line-strong px-5 font-medium hover:bg-canvas">
              {t("articles.close")}
            </button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** One article, with "Did this help?" under it. */
export function ArticleView({ slug, onBack, onSessionExpired }: { slug: string; onBack: () => void; onSessionExpired: () => void }) {
  const [article, setArticle] = useState<PortalArticle | null>(null);
  const [missing, setMissing] = useState(false);
  const [feedback, setFeedback] = useState<boolean | null>(null);

  useEffect(() => {
    setArticle(null);
    setMissing(false);
    portalApi.article(slug).then(
      (loaded) => {
        setArticle(loaded);
        setFeedback(loaded.your_feedback);
      },
      (error: unknown) => {
        if (error instanceof ApiError && error.status === 401) onSessionExpired();
        else setMissing(true);
      },
    );
  }, [slug, onSessionExpired]);

  function rate(helpful: boolean) {
    const before = feedback;
    setFeedback(helpful);
    portalApi.rateArticle(slug, helpful).catch(() => setFeedback(before));
  }

  const choice = (helpful: boolean) =>
    `inline-flex h-10 items-center gap-2 rounded-full border px-4 font-medium transition-colors ${
      feedback === helpful ? "border-ink bg-ink text-white" : "border-line-strong hover:bg-canvas"
    }`;

  return (
    <div className="mx-auto max-w-3xl">
      <button onClick={onBack} className="inline-flex items-center gap-2 text-sm font-medium text-muted hover:text-ink">
        <ArrowLeft size={15} aria-hidden="true" />
        {t("articles.back")}
      </button>

      {missing && <p className="mt-10 text-muted">{t("articles.notFound")}</p>}
      {!article && !missing && <p className="mt-10 text-muted">{t("common.loading")}</p>}

      {article && (
        <article className="mt-6 rounded-3xl border border-line bg-surface p-6 shadow-card sm:p-10">
          {article.section && <p className={`${eyebrow} text-muted`}>{article.section}</p>}
          <h1 className="mt-2 text-3xl font-medium leading-tight tracking-[-0.03em] sm:text-4xl">{article.title}</h1>
          <p className="mt-3 text-xs text-muted">
            {t("articles.updated", { when: new Date(article.updated_at).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) })}
          </p>
          <div className="mt-8">
            <ArticleText text={article.body} />
          </div>

          <div className="mt-10 flex flex-wrap items-center gap-3 border-t border-line pt-6">
            <p className="mr-2 font-medium">{t("articles.helped")}</p>
            <button onClick={() => rate(true)} aria-pressed={feedback === true} className={choice(true)}>
              <ThumbsUp size={15} aria-hidden="true" />
              {t("articles.yes")}
            </button>
            <button onClick={() => rate(false)} aria-pressed={feedback === false} className={choice(false)}>
              <ThumbsDown size={15} aria-hidden="true" />
              {t("articles.no")}
            </button>
          </div>
          {feedback !== null && (
            <p className="mt-4 text-muted" role="status">
              {feedback ? t("articles.thanks") : t("articles.sorry")}{" "}
              {!feedback && (
                <button onClick={onBack} className="font-medium text-primary-ink underline underline-offset-2">
                  {t("articles.ask")}
                </button>
              )}
            </p>
          )}
        </article>
      )}
    </div>
  );
}
