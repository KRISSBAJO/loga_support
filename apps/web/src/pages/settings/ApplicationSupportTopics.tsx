import { useCallback, useEffect, useState, type FormEvent } from "react";
import { LifeBuoy, Plus } from "lucide-react";
import { BackLink, CardHeader, CardSection, SETTINGS_CARD } from "../../components/SettingsKit.tsx";
import { Loading } from "../../components/Loading.tsx";
import { api, type AdminApplication, type ApplicationSupportTopic, type ApplicationTopicOverview } from "../../lib/api.ts";
import { toast } from "../../lib/toast.tsx";
import { fieldClass, pillButton, primaryPill } from "../../lib/ui.tsx";

const errorMessage = (caught: unknown) => caught instanceof Error ? caught.message : "Something went wrong. Please try again.";

export function ApplicationSupportTopicsSettings({ application, onBack }: { application: AdminApplication; onBack: () => void }) {
  const [overview, setOverview] = useState<ApplicationTopicOverview>();
  const [draft, setDraft] = useState<ApplicationSupportTopic>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    setError("");
    try {
      setOverview(await api.applicationSupportTopics(application.id));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, [application.id]);
  useEffect(() => { void load(); }, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft?.queue_id || saving) return;
    const { key, queue_id, ...topic } = draft;
    setSaving(true);
    setError("");
    try {
      await api.saveApplicationSupportTopic(application.id, key || null, { ...topic, queue_id });
      toast.say("Support topic saved");
      setDraft(undefined);
      await load();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  const queueName = (id: string | null) => overview?.queues.find((queue) => queue.id === id)?.name ?? "No queue";
  const edit = (topic?: ApplicationSupportTopic) => {
    setError("");
    setDraft(topic ?? {
      key: "", label: "", queue_id: overview?.queues.find((queue) => queue.is_fallback)?.id ?? null,
      visible: true, position: Math.min(100, Math.max(-1, ...(overview?.topics.map((item) => item.position) ?? [])) + 1),
    });
  };

  return (
    <section className={SETTINGS_CARD}>
      <div className="px-6 pt-5"><BackLink label={application.name} onClick={onBack} /></div>
      <CardHeader icon={LifeBuoy} title="Support topics" description="Set the names customers see and choose a queue for each topic."
        aside={overview && !draft && overview.queues.length > 0 && overview.topics.length < 30 ? (
          <button type="button" className={primaryPill} onClick={() => edit()}><Plus size={15} aria-hidden="true" /> Add topic</button>
        ) : undefined}
      />
      {error && <p role="alert" className="mx-6 mb-4 rounded-xl bg-danger-soft px-4 py-3 text-danger">{error}</p>}
      {!overview && (error
        ? <CardSection><button type="button" className={pillButton} onClick={() => void load()}>Try again</button></CardSection>
        : <Loading />)}
      {overview && (draft ? (
        <CardSection>
          <form onSubmit={save} className="space-y-4">
            <label className="block font-semibold">
              Topic name
              <input className={`${fieldClass} mt-2 w-full`} value={draft.label} maxLength={80} required
                onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
            </label>
            <label className="block font-semibold">
              Route to queue
              <select className={`${fieldClass} mt-2 w-full`} value={draft.queue_id ?? ""} required
                onChange={(event) => setDraft({ ...draft, queue_id: event.target.value })}>
                <option value="" disabled>Choose a queue</option>
                {overview.queues.map((queue) => <option key={queue.id} value={queue.id}>{queue.name}</option>)}
              </select>
            </label>
            <div className="flex flex-wrap items-end gap-x-7 gap-y-4">
              <label className="block font-semibold">
                Display order
                <input type="number" min={0} max={100} required className={`${fieldClass} mt-2 block w-24`} value={draft.position}
                  onChange={(event) => setDraft({ ...draft, position: Number(event.target.value) })} />
              </label>
              <label className="flex min-h-10 items-center gap-2 font-semibold">
                <input type="checkbox" checked={draft.visible} onChange={(event) => setDraft({ ...draft, visible: event.target.checked })} />
                Show on the customer form
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <button type="submit" disabled={saving} className={primaryPill}>{saving ? "Saving…" : "Save topic"}</button>
              <button type="button" disabled={saving} className={pillButton} onClick={() => { setDraft(undefined); setError(""); }}>Cancel</button>
            </div>
          </form>
        </CardSection>
      ) : (
        <CardSection>
          {!overview.queues.length && <p className="text-muted">Create a customer queue in Settings → Queues to route topics.</p>}
          {!overview.topics.length && overview.queues.length > 0 && <p className="text-muted">Add a topic to make it available to this application.</p>}
          {overview.topics.length > 0 && <ul className="divide-y divide-line">
            {overview.topics.map((topic) => (
              <li key={topic.key} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                <div className="min-w-0">
                  <p className="break-words font-semibold">{topic.label}</p>
                  <p className="mt-1 text-xs text-muted">{queueName(topic.queue_id)} · {topic.visible ? "Visible" : "Hidden"} · {topic.key}</p>
                </div>
                <button type="button" className={pillButton} aria-label={`Edit ${topic.label}`} onClick={() => edit(topic)}>Edit</button>
              </li>
            ))}
          </ul>}
        </CardSection>
      ))}
    </section>
  );
}
