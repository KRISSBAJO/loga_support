import { Check, CircleCheck, CircleX, ClipboardList, Hourglass, ListChecks, Lock, Plus, UserCheck, X, type LucideIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";
import { api, type EmployeeRequest, type Member } from "../lib/api.ts";
import { clockTime } from "../lib/time.ts";

// What an employee's request adds to the details beside its conversation:
// what was asked for, the manager's decision, and the steps of carrying it out.

interface Props {
  ticketId: string;
  request: EmployeeRequest;
  members: Member[];
  /** False when the workspace is paused: the steps can be read but not changed. */
  editable: boolean;
  /** Runs a change, reloads the request and says what was done. */
  onChange: (work: () => Promise<unknown>, done: string) => Promise<void>;
}

/** One part of the details rail, drawn as Conversation.tsx draws its own: a small icon heading in quiet capitals, ruled off from the next. */
function Panel({ title, icon: Icon, aside, children }: { title: string; icon: LucideIcon; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line px-5 py-5 last:border-b-0">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">
          <Icon size={13} aria-hidden="true" />
          {title}
        </h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

// The rail's row: a soft grey bar that reads as a value and opens as a choice (PICK_ROW in Conversation.tsx).
const PICK_ROW = "flex items-center gap-2.5 rounded-xl bg-stage px-3 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-primary/40 hover:bg-sunken";
// A small pill, as the rail's "Verified".
const PILL = "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold";

const APPROVAL = {
  pending: { icon: Hourglass, tone: "bg-note text-note-ink", label: "Waiting for approval" },
  approved: { icon: CircleCheck, tone: "bg-primary-soft text-primary-ink", label: "Approved" },
  declined: { icon: CircleX, tone: "bg-danger-soft text-danger", label: "Declined" },
} as const;

export function EmployeePanels({ ticketId, request, members, editable, onChange }: Props) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const done = request.tasks.filter((task) => task.done_at).length;
  const approval = request.approval;

  async function add(event: FormEvent) {
    event.preventDefault();
    const wanted = title.trim();
    if (!wanted) return;
    setAdding(true);
    await onChange(() => api.addTask(ticketId, { title: wanted }), "Step added");
    setTitle("");
    setAdding(false);
  }

  return (
    <>
      <Panel
        title="Request"
        icon={ClipboardList}
        aside={
          request.service.confidential && (
            <span className={`${PILL} bg-ink text-white`}>
              <Lock size={11} aria-hidden="true" />
              Confidential
            </span>
          )
        }
      >
        <div className="rounded-2xl bg-stage px-4 py-3.5">
          <p className="text-[15px] font-semibold leading-snug tracking-tight">{request.service.name}</p>
          {request.service.confidential && (
            <p className="mt-1 text-xs leading-relaxed text-muted">Only the staff named on this service can see this request.</p>
          )}
        </div>
        {request.answers.length > 0 && (
          <dl className="mt-3 divide-y divide-line">
            {request.answers.map((answer) => (
              <div key={answer.label} className="py-2.5 first:pt-0 last:pb-0">
                <dt className="text-[13px] text-muted">{answer.label}</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words text-[13px] font-semibold leading-snug">
                  {answer.value === true ? "Yes" : answer.value === false ? "No" : answer.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>

      {approval && (
        <Panel title="Approval" icon={UserCheck}>
          {(() => {
            const state = APPROVAL[approval.status];
            return (
              <p className={`${PILL} ${state.tone}`}>
                <state.icon size={12} aria-hidden="true" />
                {state.label}
              </p>
            );
          })()}
          <p className="mt-2.5 text-[13px] leading-relaxed">
            {approval.status === "pending" ? (
              <>
                <span className="font-medium">{approval.approver ?? "Their manager"}</span> has been asked to decide. Work starts once it is
                approved.
              </>
            ) : (
              <>
                By <span className="font-medium">{approval.approver ?? "their manager"}</span>
                {approval.decided_at && <span className="text-muted"> · {clockTime(approval.decided_at)}</span>}
              </>
            )}
          </p>
          {approval.note && <p className="mt-3 rounded-xl bg-stage px-3 py-2 text-xs leading-relaxed text-muted">“{approval.note}”</p>}
        </Panel>
      )}

      {(request.tasks.length > 0 || approval?.status !== "pending") && (
        <Panel
          title="Steps"
          icon={ListChecks}
          aside={
            request.tasks.length > 0 && (
              <span className={`${PILL} tabular-nums ${done === request.tasks.length ? "bg-primary-soft text-primary-ink" : "bg-stage text-muted"}`}>
                {`${done} of ${request.tasks.length} done`}
              </span>
            )
          }
        >
          {request.tasks.length === 0 && (
            <p className="rounded-xl border border-dashed border-line-strong px-3.5 py-3 text-[13px] leading-relaxed text-muted">No steps yet. Add the things to do for this request.</p>
          )}
          <ul className="-mx-2 space-y-0.5">
            {request.tasks.map((task) => {
              const finished = task.done_at !== null;
              return (
                <li key={task.id} className="group flex items-start gap-2.5 rounded-xl px-2 py-2 transition-colors hover:bg-stage">
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={finished}
                    aria-label={task.title}
                    disabled={!editable}
                    onClick={() => void onChange(() => api.updateTask(task.id, { done: !finished }), finished ? "Step reopened" : "Step done")}
                    className={`mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-md border transition-colors ${
                      finished ? "border-primary-ink bg-primary-ink text-white" : "border-line-strong bg-surface hover:border-ink"
                    }`}
                  >
                    {finished && <Check size={12} strokeWidth={3} aria-hidden="true" />}
                  </button>
                  <div className="min-w-0 flex-1">
                    <p className={`text-[13px] leading-snug ${finished ? "text-muted line-through" : "font-semibold"}`}>{task.title}</p>
                    <select
                      aria-label={`Who does “${task.title}”`}
                      disabled={!editable}
                      value={task.assignee_id ?? ""}
                      onChange={(event) =>
                        void onChange(() => api.updateTask(task.id, { assignee_id: event.target.value || null }), "Step updated")
                      }
                      className="bare -ml-0.5 mt-0.5 max-w-full cursor-pointer truncate rounded bg-transparent text-xs text-muted hover:text-ink"
                    >
                      <option value="">Nobody yet</option>
                      {members.map((member) => (
                        <option key={member.id} value={member.id}>
                          {member.display_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {editable && (
                    <button
                      type="button"
                      aria-label={`Remove “${task.title}”`}
                      onClick={() => void onChange(() => api.removeTask(task.id), "Step removed")}
                      className="grid size-6 shrink-0 place-items-center rounded-md text-muted opacity-0 transition-opacity hover:bg-ink/5 hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
          {editable && (
            <form onSubmit={add} className={`${PICK_ROW} mt-3`}>
              <span className="grid size-7 shrink-0 place-items-center text-muted" aria-hidden="true">
                <Plus size={15} />
              </span>
              <input
                aria-label="Add a step"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Add a step"
                maxLength={200}
                disabled={adding}
                className="bare h-8 min-w-0 flex-1 bg-transparent text-[13px] font-semibold outline-none placeholder:font-normal placeholder:text-muted"
              />
            </form>
          )}
        </Panel>
      )}
    </>
  );
}
