import { ArrowLeft, BookOpen, ExternalLink, Eye, FilePen, FileText, MessageCircleQuestion, Pencil, Plus, Search, ShieldCheck, ThumbsDown, ThumbsUp, Trash2 } from "lucide-react";
import { discovery } from "../lib/discovery.ts";
import { Loading } from "../components/Loading.tsx";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { DESK_PAGE, DESK_ROW, DeskHeader, LIST_CARD, Meta, RowTile, Toolbar } from "../components/DeskKit.tsx";
import { NavItem, PANEL, RAIL, RailBrand } from "../components/Rail.tsx";
import { BackLink, CARD_BAND, EmptyState, FIELD_LABEL, Field, FormPage, IconTile, SETTINGS_CARD, StatusPill } from "../components/SettingsKit.tsx";
import { api, ApiError, can, type Article, type ArticleGap, type ArticleSummary, type Me } from "../lib/api.ts";
import { ArticleText } from "../lib/articleText.tsx";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { darkPill, fieldClass, pillButton, primaryPill, quietButton } from "../lib/ui.tsx";
import { deskLink } from "../lib/deskHome.ts";
import { PhoneBar, usePhoneNav } from "../components/PhoneNav.tsx";

// The knowledge base for the desk the person is working in: write an article
// once, publish it to that desk's portal, and see whether it is read and helps.

interface Props {
  me: Me;
  onBack: () => void;
  onSessionExpired: () => void;
}

/** Where readers of this desk's articles go. */
export const portalUrlFor = (me: Me): string | null => ((me.desk === "employee" ? me.employee_portal_url : me.help_center_url) ?? null)?.replace(/\/$/, "") ?? null;

/** Drafted from an internal discussion and still waiting for a second reader. */
const inReview = (article: ArticleSummary) => article.status !== "published" && article.needs_review && !article.reviewed_at;

const StatusTag = ({ article }: { article: ArticleSummary }) =>
  article.status === "published" ? (
    <StatusPill tone="good" dot>
      Published
    </StatusPill>
  ) : inReview(article) ? (
    <StatusPill tone="warn" dot>
      In review
    </StatusPill>
  ) : (
    <StatusPill tone="muted">Draft</StatusPill>
  );

/** Reads, and how many readers said it helped or did not. */
function ReaderCounts({ article }: { article: ArticleSummary }) {
  return (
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
  );
}

export function Knowledge({ me, onBack, onSessionExpired }: Props) {
  const [articles, setArticles] = useState<ArticleSummary[] | null>(null);
  const [search, setSearch] = useState("");
  // null: the list. "new": a blank article. Otherwise the article being read or edited.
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
  const publishedCount = articles?.filter((article) => article.status === "published").length ?? 0;

  const phone = usePhoneNav();
  return (
    <div className={`flex h-full gap-3 overflow-hidden bg-surface p-3 text-sm ${phone.page}`}>
      <PhoneBar nav={phone} title="Knowledge" subtitle={me.workspace.name} />
      <nav onClick={phone.onRailClick} aria-label="Knowledge" className={`${RAIL} ${phone.rail} w-60 p-4`}>
        <RailBrand title={me.workspace.name} subtitle={me.desk === "employee" ? "Employee support" : "Knowledge"} />
        <div className="mt-6 space-y-1">
          <NavItem icon={BookOpen} label="Articles" count={articles && !search ? articles.length : null} active onClick={() => setOpen(null)} />
        </div>
        <div className="mt-auto">
          <NavItem icon={ArrowLeft} label="Back to inbox" count={null} active={false} onClick={onBack} />
        </div>
      </nav>

      <div className={`${PANEL} quiet-scroll min-w-0 flex-1 overflow-y-auto`}>
        <div className={DESK_PAGE}>
          {open ? (
            <ArticlePage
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
              <button onClick={onBack} className={`${pillButton} mb-6 md:hidden`}>
                <ArrowLeft size={15} aria-hidden="true" />
                Inbox
              </button>
              <DeskHeader
                icon={BookOpen}
                eyebrow="Knowledge"
                title={me.desk === "employee" ? "Articles for employees" : "Articles for customers"}
                description={`Answer a common question once. Published articles appear in the ${where}, where ${readers} can search them and are shown matching ones as they start a request.`}
                actions={
                  <button onClick={() => setOpen("new")} disabled={!canWrite} title={canWrite ? undefined : "Your role does not allow this"} className={primaryPill}>
                    <Plus size={16} aria-hidden="true" />
                    New article
                  </button>
                }
              />

              <label className="relative mb-6 block">
                <span className="sr-only">Search articles</span>
                <Search size={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" aria-hidden="true" />
                <input className={`${fieldClass} h-11 rounded-2xl pl-10`} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search articles" />
              </label>

              {gaps.length > 0 && !search && canWrite && (
                <section className={`${SETTINGS_CARD} mb-8`}>
                  <header className={`flex items-start gap-4 ${CARD_BAND}`}>
                    <IconTile icon={MessageCircleQuestion} tone="warn" />
                    <div className="min-w-0">
                      <h2 className="text-lg font-semibold tracking-tight">Questions without an article</h2>
                      <p className="mt-1 text-[14px] leading-relaxed text-muted">
                        While drafting replies, the AI found nothing published that answers these. Writing one means the next draft, and the next{" "}
                        {readers.slice(0, -1)}, has an answer.
                      </p>
                    </div>
                  </header>
                  <ul className="divide-y divide-line border-t border-line">
                    {gaps.map((gap) => (
                      <li key={gap.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-6 py-4 sm:px-7">
                        <span className="min-w-0 flex-1 basis-64">
                          <span className="block text-[14px] font-semibold leading-snug">{gap.question}</span>
                          <a href={deskLink(`?ticket=${gap.ticket_id}`)} className="mt-1 block text-xs text-muted underline-offset-2 hover:underline">
                            Asked in <span className="font-mono">{gap.reference}</span>, {timeAgo(gap.created_at)}
                          </a>
                        </span>
                        <button onClick={() => dismissGap(gap.id)} className={quietButton}>
                          Dismiss
                        </button>
                        <button
                          onClick={() => {
                            setStartTitle(gap.question);
                            setOpen("new");
                          }}
                          className={pillButton}
                        >
                          <Pencil size={13} aria-hidden="true" />
                          Write it
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {articles === null && <Loading />}
              {articles?.length === 0 &&
                (search ? (
                  <EmptyState icon={Search} title={`No article matches “${search}”.`}>
                    Try fewer words, or the way a reader would ask it.
                  </EmptyState>
                ) : (
                  <EmptyState
                    icon={BookOpen}
                    title="No articles yet"
                    action={
                      <button onClick={() => setOpen("new")} disabled={!canWrite} className={primaryPill}>
                        Write the first article
                      </button>
                    }
                  >
                    Start with the question your team answers most often. It stays a draft, seen only by your team, until you publish it.
                  </EmptyState>
                ))}

              {articles && articles.length > 0 && (
                <>
                  <Toolbar>
                    <span className="font-semibold text-ink">
                      {articles.length} {articles.length === 1 ? "article" : "articles"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{publishedCount} published</span>
                  </Toolbar>
                  <ul className={LIST_CARD}>
                    {articles.map((article) => (
                      <li key={article.id}>
                        <button onClick={() => api.article(article.id).then(setOpen, fail)} className={`${DESK_ROW} w-full items-center text-left`}>
                          <RowTile icon={FileText} tone={article.status === "published" ? "good" : inReview(article) ? "warn" : "plain"} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px] font-semibold tracking-tight">{article.title}</span>
                            <Meta>{[article.section, `Edited ${timeAgo(article.updated_at)}${article.updated_by ? ` by ${article.updated_by}` : ""}`]}</Meta>
                          </span>
                          <span className="flex shrink-0 flex-col items-end gap-1.5">
                            <StatusTag article={article} />
                            <ReaderCounts article={article} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** One article: read first, with its editor a button away on a page of its own. A new article opens straight in the editor. */
function ArticlePage(props: {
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
  const [editing, setEditing] = useState(!article);

  const published = article?.status === "published";
  const changed = !article || title !== article.title || section !== (article.section ?? "") || body !== article.body;
  const portalUrl = portalUrlFor(props.me);
  const canWrite = can(props.me, "knowledge.write");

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

  /** Back to reading: what was not saved is let go, as leaving the editor always did. */
  const stopEditing = () => {
    if (!article) return props.onClose();
    setTitle(article.title);
    setSection(article.section ?? "");
    setBody(article.body);
    setPreview(false);
    setConfirmDelete(false);
    setEditing(false);
  };

  const openInPortal = published && portalUrl && article && (
    <a href={`${portalUrl}/articles/${article.slug}`} target="_blank" rel="noopener noreferrer" className={quietButton}>
      <ExternalLink size={13} aria-hidden="true" />
      Open in the {props.where}
    </a>
  );

  const review = article?.needs_review && !published && (
    <div className={`rounded-2xl border px-5 py-4 ${article.reviewed_at ? "border-line bg-verified-soft text-verified" : "border-note-line bg-note text-note-ink"}`}>
      <p className="flex items-center gap-2 font-semibold">
        <ShieldCheck size={15} aria-hidden="true" />
        {article.reviewed_at ? `Reviewed by ${article.reviewed_by ?? "a colleague"}. It can be published.` : "Drafted from an internal discussion: it needs a second reader"}
      </p>
      {!article.reviewed_at && (
        <>
          <p className="mt-1.5 text-[13px] leading-relaxed">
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
  );

  const deleteControl = article && can(props.me, "data.manage") && (
    confirmDelete ? (
      <span className="flex flex-wrap items-center gap-2">
        <span>Delete for good? Links to it will stop working.</span>
        <button type="button" disabled={busy} onClick={() => void remove()} className={darkPill}>
          Delete
        </button>
        <button type="button" onClick={() => setConfirmDelete(false)} className={pillButton}>
          Keep
        </button>
      </span>
    ) : (
      <button type="button" onClick={() => setConfirmDelete(true)} className={`${quietButton} -ml-2.5`}>
        <Trash2 size={13} aria-hidden="true" />
        Delete
      </button>
    )
  );

  // Reading: the article as readers will see it, with what can be done to it.
  if (article && !editing) {
    return (
      <>
        <BackLink label="All articles" onClick={props.onClose} />
        <article className={SETTINGS_CARD}>
          <header className={`flex flex-wrap items-start justify-between gap-4 ${CARD_BAND}`}>
            <div className="min-w-0 flex-1 basis-72">
              <p className={FIELD_LABEL}>{article.section ?? "Article"}</p>
              <h1 className="mt-1.5 text-[1.75rem] font-semibold leading-tight tracking-[-0.03em]">{article.title}</h1>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                <StatusTag article={article} />
                <Meta>{[`Edited ${timeAgo(article.updated_at)}${article.updated_by ? ` by ${article.updated_by}` : ""}`]}</Meta>
              </div>
            </div>
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:shrink-0">
              {openInPortal}
              <button type="button" onClick={() => setEditing(true)} disabled={!canWrite} className={pillButton}>
                <Pencil size={14} aria-hidden="true" />
                Edit
              </button>
            </div>
          </header>
          {review && <div className={`border-t border-line ${CARD_BAND}`}>{review}</div>}
          <div className="border-t border-line px-6 py-8 sm:px-10">
            <div className="max-w-[68ch] text-[15px] leading-relaxed">
              {article.body.trim() ? <ArticleText text={article.body} /> : <p className="text-muted">Nothing written yet.</p>}
            </div>
          </div>
          <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-line px-6 py-4 sm:px-7">
            <p className="text-xs text-muted">
              Read {article.view_count} {article.view_count === 1 ? "time" : "times"}. {article.helpful} said it helped, {article.unhelpful} said it did not.
            </p>
            <div className="flex flex-wrap gap-2">
              {published ? (
                <button type="button" disabled={!canWrite || busy} onClick={() => void save("draft")} className={pillButton}>
                  Unpublish
                </button>
              ) : (
                <button type="button" disabled={!canWrite || busy || !title.trim() || !body.trim()} onClick={() => void save("published")} className={primaryPill}>
                  Publish
                </button>
              )}
            </div>
          </footer>
        </article>
      </>
    );
  }

  // Writing: the editor, on its own page.
  return (
    <FormPage
      back={article ? { label: "Back to the article", onClick: stopEditing } : { label: "All articles", onClick: props.onClose }}
      icon={article ? FilePen : FileText}
      tone={published ? "good" : "primary"}
      title={article ? "Edit article" : "New article"}
      description={published ? `Published in the ${props.where}. Saved changes show there straight away.` : `A draft, seen only by your team until it is published to the ${props.where}.`}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void save();
      }}
      wide
      note={
        deleteControl || (
          <>
            Start a line with <code className="font-mono">##</code> for a heading, <code className="font-mono">-</code> for a point or <code className="font-mono">1.</code> for a step. Wrap words
            in <code className="font-mono">**</code> for bold.
          </>
        )
      }
      actions={
        published ? (
          <>
            <button type="button" disabled={!canWrite || busy} onClick={() => void save("draft")} className={pillButton}>
              Unpublish
            </button>
            <button type="submit" disabled={!canWrite || busy || !changed || !title.trim()} className={primaryPill}>
              Save changes
            </button>
          </>
        ) : (
          <>
            <button type="submit" disabled={!canWrite || busy || !changed || !title.trim()} className={pillButton}>
              Save draft
            </button>
            <button type="button" disabled={!canWrite || busy || !title.trim() || !body.trim()} onClick={() => void save("published")} className={primaryPill}>
              Publish
            </button>
          </>
        )
      }
    >
      {(article || openInPortal) && (
        <div className="flex flex-wrap items-center gap-2">
          {article && <StatusTag article={article} />}
          {openInPortal}
        </div>
      )}

      {review}

      <Field label="Title">
        <input
          className={`${fieldClass} h-12 text-base font-medium`}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="The question, as someone would ask it"
          maxLength={200}
          required
        />
      </Field>
      <Field label="Section" optional>
        <input className={fieldClass} value={section} onChange={(event) => setSection(event.target.value)} placeholder="A heading to group it under, such as Payments" maxLength={80} />
      </Field>

      <div>
        <div className="flex items-end justify-between gap-3">
          <label htmlFor="article-body" className={FIELD_LABEL}>
            Article
          </label>
          <div role="tablist" aria-label="Article view" className="inline-grid grid-flow-col gap-1 rounded-full bg-stage p-1">
            {[false, true].map((mode) => (
              <button
                key={String(mode)}
                type="button"
                role="tab"
                aria-selected={preview === mode}
                onClick={() => setPreview(mode)}
                className={`h-7 rounded-full px-3.5 text-xs font-semibold transition-colors ${preview === mode ? "bg-ink text-white shadow-sm" : "text-muted hover:bg-surface hover:text-ink"}`}
              >
                {mode ? "Preview" : "Write"}
              </button>
            ))}
          </div>
        </div>
        {preview ? (
          <div className="mt-2 min-h-80 rounded-2xl border border-line bg-canvas px-6 py-5 text-[15px] leading-relaxed">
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
        {deleteControl && (
          <p className="mt-2 text-xs text-muted">
            Start a line with <code className="font-mono">##</code> for a heading, <code className="font-mono">-</code> for a point or <code className="font-mono">1.</code> for a step. Wrap words
            in <code className="font-mono">**</code> for bold.
          </p>
        )}
      </div>

      {article && (
        <p className="text-xs text-muted">
          Read {article.view_count} {article.view_count === 1 ? "time" : "times"}. {article.helpful} said it helped, {article.unhelpful} said it did not.
        </p>
      )}
    </FormPage>
  );
}
