import { toast } from "../../lib/toast.tsx";
import { Loading } from "../../components/Loading.tsx";
import { Inbox, Layers, Pencil, Plus, Route, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type AdminQueue, type Me, type QueuesOverview, type QueueTopicChange } from "../../lib/api.ts";
import { Avatar, fieldClass, pillButton, primaryPill, QUEUE_COLORS, QueueTag, type QueueColor } from "../../lib/ui.tsx";
import { CardHeader, CardSection, EmptyState, FIELD_LABEL, Field, FormPage, SETTINGS_CARD, SectionHeading, StatusPill } from "../../components/SettingsKit.tsx";
import { ConfirmButton } from "../Settings.tsx";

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

/** A queue's icon tile, on the queue's own colour (the kit's IconTile only knows its fixed tones). */
function QueueTile({ queue }: { queue: AdminQueue }) {
  const tone = QUEUE_COLORS[queue.color as QueueColor];
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded-2xl" style={{ backgroundColor: tone?.soft, color: tone?.ink }} aria-hidden="true">
      {queue.is_fallback ? <Inbox size={19} /> : <Layers size={19} />}
    </span>
  );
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

  // Making or changing a queue opens on its own page, with a way back.
  if (editing && overview) {
    return (
      <QueueForm
        queue={editing === "new" ? null : editing}
        overview={overview}
        onClose={() => setEditing(null)}
        onSaved={(message) => {
          setEditing(null);
          setNotice(message);
          void load();
        }}
      />
    );
  }

  const fallback = overview?.queues.find((queue) => queue.is_fallback);
  return (
    <>
      <PageHeading trail={`${me.workspace.name} / Settings`} title="Queues">
        A queue is a line of requests for one group of people. Name them after the way your business divides its work: by
        department, product, location or kind of request.
      </PageHeading>

      {overview === null && <Loading />}

      {overview && (
        <section className={SETTINGS_CARD}>
          <CardHeader
            icon={Layers}
            title="Your queues"
            description={`${overview.queues.length} ${overview.queues.length === 1 ? "queue" : "queues"}, each shown in the sidebar for everyone.`}
            aside={
              <button className={primaryPill} onClick={() => setEditing("new")}>
                <Plus size={15} aria-hidden="true" />
                New queue
              </button>
            }
          />

          <CardSection>
            <SectionHeading icon={Route} title="How a request finds its queue" />
            <p className="mt-3 max-w-3xl text-[14px] leading-relaxed text-muted">
              Your application can send a topic with each request (its <code className="rounded-md bg-stage px-1.5 py-0.5 font-mono text-[12px] text-ink">category</code>).
              The request goes to the queue that lists that topic.{" "}
              {fallback ? (
                <>
                  Everything else goes to <span className="font-semibold text-ink">{fallback.name}</span>.
                </>
              ) : null}{" "}
              An agent can always move a request to another queue.
            </p>
            {!fallback && (
              <p className="mt-3 flex items-start gap-2.5 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] font-medium text-danger">
                <TriangleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
                No queue catches the rest yet, so those requests have no queue.
              </p>
            )}
          </CardSection>

          {overview.queues.length === 0 ? (
            <CardSection>
              <EmptyState icon={Layers} title="No queues yet">
                Create one to start dividing the work. Its name appears beside every request that lands in it.
              </EmptyState>
            </CardSection>
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {overview.queues.map((queue) => {
                const members = overview.members.filter((member) => queue.member_ids.includes(member.id));
                const appTopics = (overview.support_applications ?? []).flatMap((application) => application.topics.filter((topic) => topic.queue_id === queue.id)
                  .map((topic) => ({ ...topic, id: `${application.id}:${topic.key}` })));
                const rawTopics = queue.categories.filter((category) => !appTopics.some((topic) => topic.key === category));
                return (
                  <li key={queue.id} className="flex flex-wrap items-start gap-x-4 gap-y-3 px-6 py-6 sm:px-7">
                    <QueueTile queue={queue} />
                    <div className="min-w-0 flex-1 basis-64">
                      <h3 className="flex flex-wrap items-center gap-2 text-[15px] font-semibold tracking-tight">
                        <span className="truncate">{queue.name}</span>
                        {queue.is_fallback && <StatusPill tone="primary">Catches everything else</StatusPill>}
                      </h3>
                      <p className="mt-0.5 text-[13px] text-muted">
                        {queue.open_count} open · {members.length} {members.length === 1 ? "person" : "people"}
                      </p>
                      {queue.description && <p className="mt-2 text-[14px] leading-relaxed text-muted">{queue.description}</p>}

                      {(appTopics.length > 0 || rawTopics.length > 0 || !queue.is_fallback) && (
                        <div className="mt-3 flex flex-wrap gap-1.5">
                          {appTopics.map((topic) => (
                            <span key={topic.id} className="rounded-md bg-stage px-2 py-1 text-xs font-semibold text-ink">{topic.label}</span>
                          ))}
                          {rawTopics.map((category) => (
                            <span key={category} className="rounded-md bg-stage px-2 py-1 font-mono text-xs text-ink">
                              {category}
                            </span>
                          ))}
                          {!queue.is_fallback && appTopics.length === 0 && rawTopics.length === 0 && (
                            <span className="text-[13px] text-muted">No topics: requests reach it only when moved here.</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-3">
                      {members.length > 0 && (
                        <div className="flex -space-x-2">
                          {members.slice(0, 5).map((member) => (
                            <span key={member.id} title={member.display_name} className="rounded-full ring-2 ring-surface">
                              <Avatar name={member.display_name} size="sm" />
                            </span>
                          ))}
                          {members.length > 5 && (
                            <span className="grid size-7 place-items-center rounded-full bg-stage text-[10px] font-semibold ring-2 ring-surface">
                              +{members.length - 5}
                            </span>
                          )}
                        </div>
                      )}
                      <button aria-label={`Edit ${queue.name}`} title="Edit" onClick={() => setEditing(queue)} className={pillButton}>
                        <Pencil size={14} aria-hidden="true" />
                        Edit
                      </button>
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
        </section>
      )}
    </>
  );
}

function QueueForm(props: {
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
  const [supportTopics, setSupportTopics] = useState<QueueTopicChange[]>([]);
  const [addingSupportTopic, setAddingSupportTopic] = useState(false);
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
    if (addingSupportTopic) return;
    if (!addTopic()) return;
    const pending = topicKey(topicDraft);
    const categories = pending && !topics.includes(pending) ? [...topics, pending] : topics;
    const changedCategories = categories.length !== (queue?.categories.length ?? 0) || categories.some((category) => !queue?.categories.includes(category));
    const draft = {
      name: name.trim(),
      description: description.trim() || null,
      ...(color ? { color } : {}),
      member_ids: memberIds,
      ...(changedCategories ? { categories } : {}),
      ...(supportTopics.length ? { support_topics: supportTopics } : {}),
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

  const close = () => {
    if (!busy) props.onClose();
  };

  return (
    <FormPage
      back={{ label: "Queues", onClick: close }}
      icon={Layers}
      title={queue ? `Edit ${queue.name}` : "New queue"}
      description="Who works it, and which requests land in it."
      onSubmit={submit}
      note="A topic can go to one queue only. An agent can always move a request to another queue."
      actions={
        <>
          <button type="button" onClick={props.onClose} disabled={busy} className={pillButton}>
            Cancel
          </button>
          <button type="submit" disabled={busy || addingSupportTopic || !name.trim()} className={primaryPill}>
            {busy ? "Saving…" : queue ? "Save changes" : "Create queue"}
          </button>
        </>
      }
    >
      <div>
        <Field label="Name">
          <input
            autoFocus
            className={`${fieldClass} h-11 text-[15px]`}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="For example: Billing and payments"
            maxLength={60}
            required
          />
        </Field>
        {!queue && !name && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {STARTERS.filter((starter) => !overview.queues.some((other) => other.name.toLowerCase() === starter.toLowerCase())).map((starter) => (
              <button
                key={starter}
                type="button"
                onClick={() => setName(starter)}
                className="h-8 rounded-full border border-line px-3 text-xs font-medium text-muted transition-colors hover:border-line-strong hover:text-ink"
              >
                {starter}
              </button>
            ))}
          </div>
        )}
      </div>

      <Field label="What belongs here" optional>
        <input
          className={`${fieldClass} h-11 text-[15px]`}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="One line your team will see"
          maxLength={200}
        />
      </Field>

      <fieldset>
        <legend className={FIELD_LABEL}>
          Colour
          {!queue && <span className="ml-1.5 font-medium normal-case tracking-normal">(optional: one is chosen for you)</span>}
        </legend>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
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
        <p className="mt-2 text-xs leading-relaxed text-muted">Shown beside the queue's name on every request, so a mixed list can be told apart at a glance.</p>
      </fieldset>

      {overview.support_applications?.length ? (
        <QueueSupportTopics queue={queue} overview={overview} changes={supportTopics} onChange={setSupportTopics}
          adding={addingSupportTopic} onAdding={setAddingSupportTopic} />
      ) : null}

      <details open={!overview.support_applications?.length} className="rounded-2xl border border-line px-4 py-3">
        <summary className="cursor-pointer font-semibold">Integration routing keys</summary>
        <label htmlFor="queue-topics" className={`${FIELD_LABEL} mt-3 block`}>Routing keys</label>
        <div className="mt-2 flex min-h-11 flex-wrap items-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 py-2 transition-colors focus-within:border-ink">
          {topics.map((topic) => (
            <span key={topic} className="inline-flex items-center gap-1 rounded-md bg-stage py-1 pl-2 pr-1 font-mono text-xs">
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
            className="bare min-w-32 flex-1 bg-transparent px-1 py-1 text-[15px] outline-none placeholder:text-muted"
            value={topicDraft}
            onChange={(event) => setTopicDraft(event.target.value)}
            onKeyDown={onTopicKey}
            onBlur={() => addTopic()}
            placeholder={topics.length === 0 ? "Type a topic and press Enter, for example Refunds" : ""}
          />
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">
          For integrations that send a category key directly.
        </p>
      </details>

      {overview.members.length > 0 && (
        <fieldset>
          <div className="flex items-baseline justify-between gap-3">
            <legend className={FIELD_LABEL}>Who works this queue</legend>
            {memberIds.length > 0 && (
              <span className="text-xs text-muted">
                {memberIds.length} {memberIds.length === 1 ? "person" : "people"}
              </span>
            )}
          </div>
          <div className="quiet-scroll mt-2 max-h-60 divide-y divide-line overflow-y-auto rounded-2xl border border-line">
            {overview.members.map((member) => {
              const checked = memberIds.includes(member.id);
              return (
                <label key={member.id} className={`flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors ${checked ? "bg-stage" : "hover:bg-stage"}`}>
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-ink"
                    checked={checked}
                    onChange={(event) =>
                      setMemberIds((current) => (event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id)))
                    }
                  />
                  <Avatar name={member.display_name} size="sm" tone={checked ? "ink" : "plain"} />
                  <span className="min-w-0 flex-1 truncate font-medium">{member.display_name}</span>
                  <span className="text-xs text-muted">{member.role === "admin" ? "Administrator" : "Agent"}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
      )}

      <label
        className={`flex items-start gap-4 rounded-2xl border px-5 py-4 ${
          queue?.is_fallback ? "border-primary/20 bg-primary-soft" : "cursor-pointer border-line hover:bg-stage"
        }`}
      >
        <span
          className={`grid size-9 shrink-0 place-items-center rounded-xl ${queue?.is_fallback ? "bg-surface text-primary-ink" : "bg-stage text-ink"}`}
          aria-hidden="true"
        >
          <Inbox size={16} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">Catch everything else</span>
          <span className="mt-0.5 block text-[13px] leading-relaxed text-muted">
            {queue?.is_fallback
              ? "This queue takes requests that match no topic. To change that, give the job to another queue."
              : "Requests that match no topic land here. Only one queue does this, so it takes over from the current one."}
          </span>
        </span>
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 shrink-0 accent-ink"
          checked={fallback}
          disabled={queue?.is_fallback}
          onChange={(event) => setFallback(event.target.checked)}
        />
      </label>

      {error && (
        <p role="alert" className="flex items-start gap-2.5 rounded-2xl bg-danger-soft px-4 py-3 text-[13px] font-medium text-danger">
          <TriangleAlert size={16} className="mt-px shrink-0" aria-hidden="true" />
          {error}
        </p>
      )}
    </FormPage>
  );
}

function QueueSupportTopics({ queue, overview, changes, onChange, adding, onAdding }: {
  queue: AdminQueue | null;
  overview: QueuesOverview;
  changes: QueueTopicChange[];
  onChange: (changes: QueueTopicChange[]) => void;
  adding: boolean;
  onAdding: (adding: boolean) => void;
}) {
  const applications = overview.support_applications ?? [];
  const [applicationId, setApplicationId] = useState(applications[0]?.id ?? "");
  const [name, setName] = useState("");
  const attached = applications.flatMap((application) => application.topics.filter((topic) => queue && topic.queue_id === queue.id)
    .map((topic) => ({ id: `${application.id}:${topic.key}`, label: topic.label, application: application.name })));
  const saved = new Set(attached.map((topic) => topic.id));
  const pending = new Set(changes.flatMap((change) => "key" in change ? [`${change.application_id}:${change.key}`] : []));
  const choices = applications.map((application) => ({
    ...application,
    topics: application.topics.filter((topic) => {
      const id = `${application.id}:${topic.key}`;
      return !saved.has(id) && !pending.has(id);
    }),
  }));
  const existingName = applications.find((application) => application.id === applicationId)?.topics.some((topic) =>
    topic.label.toLowerCase() === name.trim().toLowerCase(),
  ) || changes.some((change) => change.application_id === applicationId && "label" in change && change.label.toLowerCase() === name.trim().toLowerCase());

  function addNew() {
    if (!name.trim() || !applicationId || existingName) return;
    onChange([...changes, { application_id: applicationId, label: name.trim() }]);
    setName("");
    onAdding(false);
  }

  return (
    <fieldset>
      <legend className={FIELD_LABEL}>Topics that go here</legend>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select aria-label="Choose an existing support topic" value="" disabled={adding || !choices.some((application) => application.topics.length)}
          className={`${fieldClass} min-w-0 flex-1`}
          onChange={(event) => {
            const [application_id, key] = event.target.value.split(":");
            if (application_id && key) onChange([...changes, { application_id, key }]);
          }}>
          <option value="">Choose an existing topic</option>
          {choices.filter((application) => application.topics.length).map((application) => (
            <optgroup key={application.id} label={application.name}>
              {application.topics.map((topic) => {
                const current = overview.queues.find((item) => item.id === topic.queue_id);
                return <option key={topic.key} value={`${application.id}:${topic.key}`}>{topic.label}{current ? ` · move from ${current.name}` : ""}</option>;
              })}
            </optgroup>
          ))}
        </select>
        <button type="button" aria-expanded={adding} disabled={adding} className={pillButton} onClick={() => onAdding(true)}>
          <Plus size={15} aria-hidden="true" /> Add topic
        </button>
      </div>
      {adding && (
        <div className="mt-3 grid gap-3 rounded-2xl border border-line bg-stage p-4">
          {applications.length > 1 && (
            <Field label="Application">
              <select className={fieldClass} value={applicationId} onChange={(event) => setApplicationId(event.target.value)}>
                {applications.map((application) => <option key={application.id} value={application.id}>{application.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="Customer-facing topic name">
            <input autoFocus className={fieldClass} value={name} maxLength={80} placeholder="For example: Refund status"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addNew(); } }} />
          </Field>
          {existingName && <p className="text-xs text-danger">This topic already exists. Choose it from the list or edit it in Applications.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primaryPill} onClick={addNew} disabled={!name.trim() || existingName}>Add to queue</button>
            <button type="button" className={pillButton} onClick={() => { setName(""); onAdding(false); }}>Cancel topic</button>
          </div>
        </div>
      )}
      {(attached.length > 0 || changes.length > 0) && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {attached.map((topic) => <li key={topic.id} className="rounded-md bg-stage px-2 py-1 text-xs" title={topic.application}>{topic.label}</li>)}
          {changes.map((change, index) => {
            const application = applications.find((item) => item.id === change.application_id);
            const label = "label" in change ? change.label : application?.topics.find((topic) => topic.key === change.key)?.label;
            return (
              <li key={`${change.application_id}:${"key" in change ? change.key : change.label}`} className="inline-flex items-center gap-1 rounded-md bg-primary-soft py-1 pl-2 pr-1 text-xs font-medium text-primary-ink" title={application?.name}>
                {label}
                <button type="button" aria-label={`Remove pending topic ${label}`} onClick={() => onChange(changes.filter((_, entry) => entry !== index))}
                  className="grid size-5 place-items-center rounded-full hover:bg-ink/10"><X size={12} aria-hidden="true" /></button>
              </li>
            );
          })}
        </ul>
      )}
      <p className="mt-2 text-xs leading-relaxed text-muted">Topic changes take effect when you save the queue. New topics appear in the application’s support form.</p>
    </fieldset>
  );
}
