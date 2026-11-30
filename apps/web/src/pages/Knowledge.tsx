import { ArrowLeft, BookOpen, ExternalLink, Eye, Plus, Search, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { discovery } from "../lib/discovery.ts";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { NavItem, PageHeading, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { api, ApiError, can, type Article, type ArticleGap, type ArticleSummary, type Me } from "../lib/api.ts";
import { ArticleText } from "../lib/articleText.tsx";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";

// The knowledge base for the desk the person is working in: write an article
// once, publish it to that desk's portal, and see whether it is read and helps.

interface Props {
  me: Me;
  onBack: () => void;
  onSessionExpired: () => void;
}

/** Where readers of this desk's articles go. */
export const portalUrlFor = (me: Me): string | null => ((me.desk === "employee" ? me.employee_portal_url : me.help_center_url) ?? null)?.replace(/\/$/, "") ?? null;

const StatusTag = ({ status }: { status: ArticleSummary["status"] }) =>
  status === "published" ? (
    <span className="rounded-full bg-verified-soft px-2 py-0.5 text-[11px] font-semibold text-verified">Published</span>
  ) : (
    <span className="rounded-full bg-sunken px-2 py-0.5 text-[11px] font-semibold text-muted">Draft</span>
  );

export function Knowledge({ me, onBack, onSessionExpired }: Props) {
  const [articles, setArticles] = useState<ArticleSummary[] | null>(null);
  const [search, setSearch] = useState("");
  // null: the list. "new": a blank article. Otherwise the article being edited.
  const [open, setOpen] = useState<Article | "new" | null>(null);
  // Questions an AI draft found no article for, and the title a new article starts with.
  const [gaps, setGaps] = useState<ArticleGap[]>([]);
  const [startTitle, setStartTitle] = useState("");

  const loadGaps = useCallback(() => api.articleGaps().then((result) => setGaps(result.gaps), () => setGaps([])), []);
  useEffect(() => {
    void loadGaps();
  }, [loadGaps]);

  const dismissGap = (id: string) => {
    setGaps((current) => current.filter((gap) => gap.id !== id));
    api.dismissArticleGap(id).catch(() => void loadGaps());
  };

  const fail = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 401) onSessionExpired();
      else toast.error(error instanceof Error && error.message ? error.message : "Something went wrong.");
    },
    [onSessionExpired],
  );

  const load = useCallback(
    (query: string) => api.articles(query).then((result) => setArticles(result.articles), fail),
    [fail],
  );

  // Searching waits for a pause in typing.
  useEffect(() => {
    const timer = window.setTimeout(() => void load(search.trim()), search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [search, load]);

  const readers = me.desk === "employee" ? "employees" : "customers";
  const canWrite = can(me, "knowledge.write");
  const where = me.desk === "employee" ? "employee portal" : "help center";

  return (
    <div className="flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm">
      <nav aria-label="Knowledge" className={`${RAIL} hidden w-60 p-4 md:flex`}>
        <RailBrand title={me.workspace.name} subtitle={me.desk === "employee" ? "Employee support" : "Knowledge"} />
        <div className="mt-6 space-y-1">
          <NavItem icon={BookOpen} label="Articles" count={articles && !search ? articles.length : null} active onClick={() => setOpen(null)} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className="mx-auto max-w-4xl px-6 py-8 sm:px-10 sm:py-12">
          {open ? (
            <Editor
              me={me}
              article={open === "new" ? null : open}
              startTitle={open === "new" ? startTitle : ""}
              where={where}
              onClose={() => {
                setOpen(null);
                setStartTitle("");
                void load(search.trim());
              }}
              onSaved={setOpen}
              onFail={fail}
            />
          ) : (
            <>
              <button onClick={onBack} className={`${pillButton} mb-8 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <PageHeading trail="Knowledge" title={me.desk === "employee" ? "Articles for employees" : "Articles for customers"}>
                Answer a common question once. Published articles appear in the {where}, where {readers} can search them and are shown
                matching ones as they start a request.
              </PageHeading>

              <div className="mb-5 flex flex-wrap items-center gap-3">
                <label className="relative min-w-0 flex-1">
                  <span className="sr-only">Search articles</span>
                  <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
                  <input className={`${fieldClass} pl-10`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search articles" />
                </label>
                <button onClick={() => setOpen("new")} disabled={!canWrite} title={canWrite ? undefined : "Your role does not allow this"} className={primaryPill}>
                  <Plus size={16} aria-hidden="true" />
                  New article
                </button>
              </div>

              {gaps.length > 0 && !search && canWrite && (
                <section className="mb-6 rounded-3xl border border-note-line bg-note px-5 py-5">
                  <p className="font-semibold text-note-ink">Questions without an article</p>
                  <p className="mt-1 text-note-ink/80">
                    While drafting replies, the AI found nothing published that answers these. Writing one means the next draft, and the next{" "}
                    {readers.slice(0, -1)}, has an answer.
                  </p>
                  <ul className="mt-3 space-y-2">
                    {gaps.map((gap) => (
                      <li key={gap.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-surface px-4 py-3">
                        <span className="min-w-0 flex-1">
                          <span className="block font-medium">{gap.question}</span>
                          <a href={`/?ticket=${gap.ticket_id}`} className="mt-0.5 block text-xs text-muted underline-offset-2 hover:underline">
                            Asked in <span className="font-mono">{gap.reference}</span>, {timeAgo(gap.created_at)}
                          </a>
                        </span>
                        <button
                          onClick={() => {
                            setStartTitle(gap.question);
                            setOpen("new");
                          }}
                          className={pillButton}
                        >
                          Write it
                        </button>
                        <button onClick={() => dismissGap(gap.id)} className={quietButton}>
                          Dismiss
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {articles === null && <Loading />}
              {articles?.length === 0 &&
                (search ? (
                  <p className="rounded-2xl border border-dashed border-line-strong px-5 py-10 text-center text-muted">No article matches “{search}”.</p>
                ) : (
                  <div className="rounded-3xl border border-dashed border-line-strong px-6 py-12 text-center">
                    <p className="text-lg font-medium tracking-tight">No articles yet</p>
                    <p className="mx-auto mt-2 max-w-md leading-relaxed text-muted">
                      Start with the question your team answers most often. It stays a draft, seen only by your team, until you publish it.
                    </p>
                    <button onClick={() => setOpen("new")} disabled={!canWrite} className={`${primaryPill} mt-5`}>
                      Write the first article
                    </button>
                  </div>
                ))}

              {articles && articles.length > 0 && (
                <ul className="overflow-hidden rounded-3xl border border-line shadow-card">
                  {articles.map((article) => (
                    <li key={article.id} className="border-t border-line first:border-t-0">
                      <button
                        onClick={() => api.article(article.id).then(setOpen, fail)}
                        className="flex w-full items-center gap-4 px-5 py-4 text-left transition-colors hover:bg-canvas"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-semibold tracking-tight">{article.title}</span>
                          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                            <StatusTag status={article.status} />
                            {article.section && <span>{article.section}</span>}
                            <span>
                              Edited {timeAgo(article.updated_at)}
                              {article.updated_by ? ` by ${article.updated_by}` : ""}
                            </span>
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-3 text-xs tabular-nums text-muted" title="Reads, and how many readers said it helped or did not">
                          <span className="inline-flex items-center gap-1">
                            <Eye size={13} aria-hidden="true" />
                            {article.view_count}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ThumbsUp size={13} aria-hidden="true" />
                            {article.helpful}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <ThumbsDown size={13} aria-hidden="true" />
                            {article.unhelpful}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Editor(props: {
  me: Me;
  article: Article | null;
  /** For a new article: the question it is being written to answer. */
  startTitle: string;
  where: string;
  onClose: () => void;
  onSaved: (article: Article) => void;
  onFail: (error: unknown) => void;
}) {
  const { article } = props;
  const [title, setTitle] = useState(article?.title ?? props.startTitle);
  const [section, setSection] = useState(article?.section ?? "");
  const [body, setBody] = useState(article?.body ?? "");
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const published = article?.status === "published";
  const changed = !article || title !== article.title || section !== (article.section ?? "") || body !== article.body;
  const portalUrl = portalUrlFor(props.me);

  async function save(status?: "draft" | "published") {
    setBusy(true);
    try {
      const fields = { title: title.trim(), body, section: section.trim() || null };
      const saved = article ? await api.updateArticle(article.id, { ...fields, ...(status ? { status } : {}) }) : await api.createArticle(fields);
      const result = !article && status ? await api.updateArticle(saved.id, { status }) : saved;
      props.onSaved(result);
      toast.success(status === "published" ? `Published to the ${props.where}.` : status === "draft" ? "Unpublished. It is a draft again." : "Saved.");
    } catch (error) {
      props.onFail(error);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!article) return;
    setBusy(true);
    try {
      await api.deleteArticle(article.id);
      toast.success("Article deleted.");
      props.onClose();
    } catch (error) {
      props.onFail(error);
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={props.onClose} className={pillButton}>
          <ArrowLeft size={15} aria-hidden="true" />
          All articles
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {article && <StatusTag status={article.status} />}
          {published && portalUrl && (
            <a href={`${portalUrl}/articles/${article.slug}`} target="_blank" rel="noopener noreferrer" className={quietButton}>
              <ExternalLink size={13} aria-hidden="true" />
              Open in the {props.where}
            </a>
          )}
        </div>
      </div>

      {article?.needs_review && !published && (
        <div className={`mb-6 rounded-2xl border px-5 py-4 ${article.reviewed_at ? "border-line bg-verified-soft text-verified" : "border-note-line bg-note text-note-ink"}`}>
          <p className="font-semibold">{article.reviewed_at ? `Reviewed by ${article.reviewed_by ?? "a colleague"}. It can be published.` : "Drafted from an internal discussion: it needs a second reader"}</p>
          {!article.reviewed_at && (
            <>
              <p className="mt-1 leading-relaxed">
                {article.drafted_by ?? "Someone"} started this from {article.source_ticket_id ? "the team's notes on a request" : "a thread in a channel"}. Rewrite it for the people who will read it, take out names and anything
                internal, then ask a colleague to read it through. It cannot be published until someone other than {article.drafted_by ?? "its drafter"} has.
              </p>
              <button
                type="button"
                className={`${pillButton} mt-3`}
                disabled={busy || changed}
                title={changed ? "Save your changes first" : undefined}
                onClick={() =>
                  void discovery.reviewArticle(article.id).then(
                    () => api.article(article.id).then((fresh) => {
                      props.onSaved(fresh);
                      toast.success("Marked as reviewed.");
                    }),
                    props.onFail,
                  )
                }
              >
                I have read it through: it is fit to publish
              </button>
            </>
          )}
        </div>
      )}

      <label className="block font-medium">
        Title
        <input
          className={`${fieldClass} mt-2 h-12 text-base`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="The question, as someone would ask it"
          maxLength={200}
          required
        />
      </label>
      <label className="mt-5 block font-medium">
        Section <span className="font-normal text-muted">(optional)</span>
        <input
          className={`${fieldClass} mt-2`}
          value={section}
          onChange={(event) => setSection(event.target.value)}
          placeholder="A heading to group it under, such as Payments"
          maxLength={80}
        />
      </label>

      <div className="mt-5">
        <div className="flex items-end justify-between gap-3">
          <label htmlFor="article-body" className="font-medium">
            Article
          </label>
          <div role="tablist" aria-label="Article view" className="inline-flex rounded-xl bg-sunken p-1">
            {[false, true].map((mode) => (
              <button
                key={String(mode)}
                type="button"
                role="tab"
                aria-selected={preview === mode}
                onClick={() => setPreview(mode)}
                className={`rounded-lg px-3 py-1 text-xs font-medium ${preview === mode ? "bg-surface text-ink shadow-sm" : "text-muted hover:text-ink"}`}
              >
                {mode ? "Preview" : "Write"}
              </button>
            ))}
          </div>
        </div>
        {preview ? (
          <div className="mt-2 min-h-80 rounded-2xl border border-line px-5 py-4">
            {body.trim() ? <ArticleText text={body} /> : <p className="text-muted">Nothing written yet.</p>}
          </div>
        ) : (
          <textarea
            id="article-body"
            className="mt-2 min-h-80 w-full resize-y rounded-2xl border border-line bg-surface px-4 py-3 text-[15px] leading-relaxed placeholder:text-muted"
            rows={16}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={50_000}
            placeholder={"Write the answer in plain words.\n\n## A heading\n- A point\n1. A step\n**Bold**, `code` and [a link](https://example.com)"}
          />
        )}
        <p className="mt-2 text-xs text-muted">
          Start a line with <code className="font-mono">##</code> for a heading, <code className="font-mono">-</code> for a point or{" "}
          <code className="font-mono">1.</code> for a step. Wrap words in <code className="font-mono">**</code> for bold.
        </p>
      </div>

      <div className="mt-8 flex flex-wrap items-center gap-2 border-t border-line pt-6">
        {published ? (
          <>
            <button type="submit" disabled={!can(props.me, "knowledge.write") || busy || !changed || !title.trim()} className={primaryPill}>
              Save changes
            </button>
            <button type="button" disabled={!can(props.me, "knowledge.write") || busy} onClick={() => void save("draft")} className={pillButton}>
              Unpublish
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={!can(props.me, "knowledge.write") || busy || !title.trim() || !body.trim()} onClick={() => void save("published")} className={primaryPill}>
              Publish
            </button>
            <button type="submit" disabled={!can(props.me, "knowledge.write") || busy || !changed || !title.trim()} className={pillButton}>
              Save draft
            </button>
          </>
        )}
        {article && can(props.me, "data.manage") && (
          <span className="ml-auto flex items-center gap-2">
            {confirmDelete ? (
              <>
                <span className="text-xs text-muted">Delete for good? Links to it will stop working.</span>
                <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
                  Delete
                </button>
                <button type="button" onClick={() => setConfirmDelete(false)} className={pillButton}>
                  Keep
                </button>
              </>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className={quietButton}>
                <Trash2 size={13} aria-hidden="true" />
                Delete
              </button>
            )}
          </span>
        )}
      </div>

      {article && (
        <p className="mt-4 text-xs text-muted">
          Read {article.view_count} {article.view_count === 1 ? "time" : "times"}. {article.helpful} said it helped, {article.unhelpful} said it did not.
        </p>
      )}
    </form>
  );
}
