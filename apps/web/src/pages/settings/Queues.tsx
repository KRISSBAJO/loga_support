import { toast } from "../../lib/toast.tsx";
import { Loading } from "../../components/Loading.tsx";
import { Inbox, Layers, Pencil, Plus, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { Dialog } from "../../components/Dialog.tsx";
import { PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type AdminQueue, type Me, type QueuesOverview } from "../../lib/api.ts";
import { Avatar, fieldClass, pillButton, primaryPill, QUEUE_COLORS, QueueTag, type QueueColor } from "../../lib/ui.tsx";
import { ConfirmButton } from "../Settings.tsx";

const CARD = "rounded-3xl border border-line bg-surface shadow-card";

// Every business divides its work differently, so nothing here is fixed: these
// are only starting points for the name of a first queue.
const STARTERS = [
  "Billing and payments",
  "Technical support",
  "Orders and delivery",
  "Bookings",
  "Accounts and sign-in",
  "Returns and refunds",
  "Appointments",
  "Admissions",
];

/** The same rule the server applies: "Tuition fees" is sent by an application as tuition_fees. */
function topicKey(label: string): string | null {
  const key = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z][a-z0-9_]{0,62}$/.test(key) ? key : null;
}

/** How a company divides its work: one queue per group of people, with the topics that land in it. */
export function QueuesSettings({ me, onError }: { me: Me; onError: (caught: unknown) => void }) {
  const [overview, setOverview] = useState<QueuesOverview | null>(null);
  const [editing, setEditing] = useState<AdminQueue | "new" | null>(null);
  const setNotice = (message: string | null) => {
    if (message) toast.say(message);
  };

  const load = useCallback(() => api.adminQueues().then(setOverview, onError), [onError]);
  useEffect(() => {
    void load();
  }, [load]);

  async function remove(queue: AdminQueue) {
    try {
      const { moved } = await api.deleteQueue(queue.id);
      setNotice(
        moved > 0
          ? `${queue.name} was removed. Its ${moved} ${moved === 1 ? "request" : "requests"} moved to your catch-all queue.`
          : `${queue.name} was removed.`,
      );
      await load();
    } catch (caught) {
      onError(caught);
    }
  }

  const fallback = overview?.queues.find((queue) => queue.is_fallback);
  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Queues">
        A queue is a line of requests for one group of people. Name them after the way your business divides its work: by
        department, product, location or kind of request.
      </PageHeading>

      {editing && overview && (
        <QueueDialog
          queue={editing === "new" ? null : editing}
          overview={overview}
          onClose={() => setEditing(null)}
          onSaved={(message) => {
            setEditing(null);
            setNotice(message);
            void load();
          }}
        />
      )}

      {overview === null && <Loading />}

      {overview && (
        <>
          <section className={`${CARD} mb-6 flex flex-wrap items-center justify-between gap-4 px-6 py-5 sm:px-7`}>
            <div className="min-w-0 flex-1 basis-72">
              <h2 className="text-lg font-medium tracking-tight">How a request finds its queue</h2>
              <p className="mt-1 leading-relaxed text-muted">
                Your application can send a topic with each request (its <code className="font-mono text-[13px] text-ink">category</code>).
                The request goes to the queue that lists that topic.{" "}
                {fallback ? (
                  <>
                    Everything else goes to <span className="font-medium text-ink">{fallback.name}</span>.
                  </>
                ) : (
                  <span className="font-medium text-danger">No queue catches the rest yet, so those requests have no queue.</span>
                )}{" "}
                An agent can always move a request to another queue.
              </p>
            </div>
            <button className={primaryPill} onClick={() => setEditing("new")}>
              <Plus size={15} aria-hidden="true" />
              New queue
            </button>
          </section>

          {overview.queues.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-line-strong px-5 py-14 text-center text-muted">
              No queues yet. Create one to start dividing the work.
            </p>
          ) : (
            <ul className="grid gap-4 lg:grid-cols-2">
              {overview.queues.map((queue) => {
                const members = overview.members.filter((member) => queue.member_ids.includes(member.id));
                return (
                  <li key={queue.id} className={`${CARD} flex flex-col p-6`}>
                    <div className="flex items-start gap-3">
                      <span
                        className="grid size-10 shrink-0 place-items-center rounded-xl"
                        style={{ backgroundColor: QUEUE_COLORS[queue.color as QueueColor]?.soft, color: QUEUE_COLORS[queue.color as QueueColor]?.ink }}
                      >
                        {queue.is_fallback ? <Inbox size={18} aria-hidden="true" /> : <Layers size={18} aria-hidden="true" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <h3 className="truncate text-lg font-medium tracking-tight">{queue.name}</h3>
                        <p className="text-xs text-muted">
                          {queue.open_count} open · {members.length} {members.length === 1 ? "person" : "people"}
                        </p>
                      </div>
                      <button
                        aria-label={`Edit ${queue.name}`}
                        title="Edit"
                        onClick={() => setEditing(queue)}
                        className="grid size-9 shrink-0 place-items-center rounded-full text-muted transition-colors hover:bg-ink/5 hover:text-ink"
                      >
                        <Pencil size={15} aria-hidden="true" />
                      </button>
                    </div>

                    {queue.description && <p className="mt-4 leading-relaxed text-muted">{queue.description}</p>}

                    <div className="mt-4 flex flex-wrap gap-1.5">
                      {queue.is_fallback && (
                        <span className="rounded-full bg-primary-soft px-2.5 py-1 text-xs font-semibold text-primary-ink">
                          Catches everything else
                        </span>
                      )}
                      {queue.categories.map((category) => (
                        <span key={category} className="rounded-full bg-sunken px-2.5 py-1 font-mono text-xs">
                          {category}
                        </span>
                      ))}
                      {!queue.is_fallback && queue.categories.length === 0 && (
                        <span className="rounded-full bg-canvas px-2.5 py-1 text-xs text-muted">No topics: requests reach it only when moved here</span>
                      )}
                    </div>

                    <div className="mt-auto flex items-center justify-between gap-3 pt-5">
                      <div className="flex -space-x-2">
                        {members.slice(0, 6).map((member) => (
                          <span key={member.id} title={member.display_name} className="rounded-full ring-2 ring-surface">
                            <Avatar name={member.display_name} size="sm" />
                          </span>
                        ))}
                        {members.length > 6 && (
                          <span className="grid size-7 place-items-center rounded-full bg-sunken text-[10px] font-semibold ring-2 ring-surface">
                            +{members.length - 6}
                          </span>
                        )}
                      </div>
                      {!queue.is_fallback && (
                        <ConfirmButton
                          label="Remove"
                          question={
                            queue.open_count > 0
                              ? `Remove ${queue.name}? Its requests move to ${fallback?.name ?? "no queue"}.`
                              : `Remove ${queue.name}?`
                          }
                          onConfirm={() => remove(queue)}
                        />
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </>
  );
}

function QueueDialog(props: {
  queue: AdminQueue | null;
  overview: QueuesOverview;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { queue, overview } = props;
  const [name, setName] = useState(queue?.name ?? "");
  const [description, setDescription] = useState(queue?.description ?? "");
  // A new queue is given the colour used least, unless one is chosen here.
  const [color, setColor] = useState<string | null>(queue?.color ?? null);
  const [topics, setTopics] = useState<string[]>(queue?.categories ?? []);
  const [topicDraft, setTopicDraft] = useState("");
  const [memberIds, setMemberIds] = useState<string[]>(queue?.member_ids ?? []);
  // The catch-all job can be given to a queue here, never taken away: another queue must take it.
  const [fallback, setFallback] = useState(queue?.is_fallback ?? overview.queues.length === 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const taken = new Map(
    overview.queues.filter((other) => other.id !== queue?.id).flatMap((other) => other.categories.map((key) => [key, other.name] as const)),
  );

  function addTopic(): boolean {
    if (!topicDraft.trim()) return true;
    const key = topicKey(topicDraft);
    if (!key) {
      setError(`“${topicDraft.trim()}” cannot be used as a topic. Use letters and numbers, starting with a letter.`);
      return false;
    }
    if (taken.has(key)) {
      setError(`“${key}” already goes to ${taken.get(key)}. A topic can go to one queue only.`);
      return false;
    }
    setError(null);
    setTopics((current) => (current.includes(key) ? current : [...current, key]));
    setTopicDraft("");
    return true;
  }

  function onTopicKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      addTopic();
    } else if (event.key === "Backspace" && !topicDraft && topics.length > 0) {
      setTopics((current) => current.slice(0, -1));
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!addTopic()) return;
    const pending = topicKey(topicDraft);
    const draft = {
      name: name.trim(),
      description: description.trim() || null,
      ...(color ? { color } : {}),
      member_ids: memberIds,
      categories: pending && !topics.includes(pending) ? [...topics, pending] : topics,
      ...(fallback && !queue?.is_fallback ? { fallback: true as const } : {}),
    };
    setBusy(true);
    setError(null);
    try {
      if (queue) await api.updateQueue(queue.id, draft);
      else await api.createQueue(draft);
      props.onSaved(queue ? `${draft.name} was updated.` : `${draft.name} is ready. It now appears in the sidebar for everyone.`);
    } catch (caught) {
      setError(caught instanceof ApiError && [409, 422].includes(caught.status) ? caught.message : "That could not be saved. Please try again.");
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={queue ? `Edit ${queue.name}` : "New queue"}
      subtitle="Who works it, and which requests land in it."
      icon={<Layers size={20} aria-hidden="true" />}
      onClose={props.onClose}
      dismissable={!busy}
    >
      <form onSubmit={submit}>
        <label className="mt-6 block font-medium">
          Name
          <input
            autoFocus
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="For example: Billing and payments"
            maxLength={60}
            required
          />
        </label>
        {!queue && !name && (
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {STARTERS.filter((starter) => !overview.queues.some((other) => other.name.toLowerCase() === starter.toLowerCase())).map((starter) => (
              <button
                key={starter}
                type="button"
                onClick={() => setName(starter)}
                className="rounded-full border border-line px-2.5 py-1 text-xs text-muted transition-colors hover:border-line-strong hover:text-ink"
              >
                {starter}
              </button>
            ))}
          </div>
        )}

        <label className="mt-5 block font-medium">
          What belongs here <span className="font-normal text-muted">(optional)</span>
          <input
            className={`${fieldClass} mt-2 h-12 font-normal`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="One line your team will see"
            maxLength={200}
          />
        </label>

        <fieldset className="mt-5">
          <legend className="font-medium">
            Colour <span className="font-normal text-muted">{queue ? "" : "(optional: one is chosen for you)"}</span>
          </legend>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {(Object.keys(QUEUE_COLORS) as QueueColor[]).map((key) => (
              <button
                key={key}
                type="button"
                aria-label={QUEUE_COLORS[key].label}
                aria-pressed={color === key}
                title={QUEUE_COLORS[key].label}
                onClick={() => setColor(key)}
                className={`grid size-9 place-items-center rounded-full border-2 transition-transform ${color === key ? "scale-110 border-ink" : "border-transparent hover:scale-105"}`}
              >
                <span className="size-6 rounded-full" style={{ backgroundColor: QUEUE_COLORS[key].dot }} />
              </button>
            ))}
            {name.trim() && color && (
              <span className="ml-2">
                <QueueTag name={name.trim()} color={color} />
              </span>
            )}
          </div>
          <p className="mt-2 text-[13px] text-muted">Shown beside the queue's name on every request, so a mixed list can be told apart at a glance.</p>
        </fieldset>

        <div className="mt-5">
          <label htmlFor="queue-topics" className="font-medium">
            Topics that go here <span className="font-normal text-muted">(optional)</span>
          </label>
          <div className="mt-2 flex min-h-12 flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 py-2 transition-colors focus-within:border-ink">
            {topics.map((topic) => (
              <span key={topic} className="inline-flex items-center gap-1 rounded-full bg-sunken py-1 pl-2.5 pr-1 font-mono text-xs">
                {topic}
                <button
                  type="button"
                  aria-label={`Remove topic ${topic}`}
                  onClick={() => setTopics((current) => current.filter((entry) => entry !== topic))}
                  className="grid size-4 place-items-center rounded-full text-muted hover:bg-ink/10 hover:text-ink"
                >
                  <X size={11} aria-hidden="true" />
                </button>
              </span>
            ))}
            <input
              id="queue-topics"
              className="bare min-w-32 flex-1 bg-transparent px-1 py-1 outline-none placeholder:text-muted"
              value={topicDraft}
              onChange={(event) => setTopicDraft(event.target.value)}
              onKeyDown={onTopicKey}
              onBlur={() => addTopic()}
              placeholder={topics.length === 0 ? "Type a topic and press Enter, for example Refunds" : ""}
            />
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted">
            Shown as the value your application sends as a request's category. A topic can go to one queue only.
          </p>
        </div>

        {overview.members.length > 0 && (
          <fieldset className="mt-5">
            <legend className="font-medium">Who works this queue</legend>
            <div className="quiet-scroll mt-2 max-h-44 space-y-1 overflow-y-auto rounded-xl border border-line p-1.5">
              {overview.members.map((member) => {
                const checked = memberIds.includes(member.id);
                return (
                  <label key={member.id} className={`flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 ${checked ? "bg-canvas" : "hover:bg-canvas"}`}>
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-ink"
                      checked={checked}
                      onChange={(event) =>
                        setMemberIds((current) => (event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id)))
                      }
                    />
                    <Avatar name={member.display_name} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{member.display_name}</span>
                    <span className="text-xs text-muted">{member.role === "admin" ? "Administrator" : "Agent"}</span>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        <label className={`mt-5 flex items-start gap-3 rounded-2xl p-4 ${queue?.is_fallback ? "bg-primary-soft" : "bg-canvas"}`}>
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-ink"
            checked={fallback}
            disabled={queue?.is_fallback}
            onChange={(event) => setFallback(event.target.checked)}
          />
          <span>
            <span className="block font-medium">Catch everything else</span>
            <span className="mt-0.5 block leading-relaxed text-muted">
              {queue?.is_fallback
                ? "This queue takes requests that match no topic. To change that, give the job to another queue."
                : "Requests that match no topic land here. Only one queue does this, so it takes over from the current one."}
            </span>
          </span>
        </label>

        {error && (
          <p role="alert" className="mt-4 rounded-xl bg-danger-soft px-4 py-2.5 text-danger">
            {error}
          </p>
        )}
        <div className="mt-7 flex justify-end gap-2">
          <button type="button" onClick={props.onClose} disabled={busy} className={`${pillButton} h-11 px-5`}>
            Cancel
          </button>
          <button type="submit" disabled={busy || !name.trim()} className={`${primaryPill} h-11 px-6`}>
            {busy ? "Saving…" : queue ? "Save changes" : "Create queue"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
