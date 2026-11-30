import { Check, CircleCheck, CircleX, Hourglass, Lock, Plus, X } from "lucide-react";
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

function Panel({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line px-5 py-5 last:border-b-0">
      <div className="mb-3.5 flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-semibold uppercase tracking-[0.09em] text-muted">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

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
        aside={
          request.service.confidential && (
            <span className="inline-flex items-center gap-1 rounded-full bg-ink px-2 py-0.5 text-[11px] font-semibold text-white">
              <Lock size={11} aria-hidden="true" />
              Confidential
            </span>
          )
        }
      >
        <p className="text-[15px] font-semibold leading-snug tracking-tight">{request.service.name}</p>
        {request.service.confidential && (
          <p className="mt-1.5 text-xs leading-relaxed text-muted">Only the staff named on this service can see this request.</p>
        )}
        {request.answers.length > 0 && (
          <dl className="mt-3 space-y-3 border-t border-line pt-3">
            {request.answers.map((answer) => (
              <div key={answer.label}>
                <dt className="text-xs text-muted">{answer.label}</dt>
                <dd className="mt-0.5 whitespace-pre-wrap break-words font-medium leading-snug">
                  {answer.value === true ? "Yes" : answer.value === false ? "No" : answer.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </Panel>

      {approval && (
        <Panel title="Approval">
          {(() => {
            const state = APPROVAL[approval.status];
            return (
              <p className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${state.tone}`}>
                <state.icon size={13} aria-hidden="true" />
                {state.label}
              </p>
            );
          })()}
          <p className="mt-2.5 leading-relaxed">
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
          {approval.note && <p className="mt-2 rounded-xl bg-canvas px-3 py-2 text-xs leading-relaxed text-muted">“{approval.note}”</p>}
        </Panel>
      )}

      {(request.tasks.length > 0 || approval?.status !== "pending") && (
        <Panel
          title="Steps"
          aside={request.tasks.length > 0 && <span className="text-xs tabular-nums text-muted">{`${done} of ${request.tasks.length} done`}</span>}
        >
          {request.tasks.length === 0 && <p className="leading-relaxed text-muted">No steps yet. Add the things to do for this request.</p>}
          <ul className="space-y-2.5">
            {request.tasks.map((task) => {
              const finished = task.done_at !== null;
              return (
                <li key={task.id} className="group flex items-start gap-2.5">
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
                    <p className={`leading-snug ${finished ? "text-muted line-through" : "font-medium"}`}>{task.title}</p>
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
            <form onSubmit={add} className="mt-3 flex items-center gap-2 border-t border-line pt-3">
              <Plus size={15} className="shrink-0 text-muted" aria-hidden="true" />
              <input
                aria-label="Add a step"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="Add a step"
                maxLength={200}
                disabled={adding}
                className="bare min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted"
              />
            </form>
          )}
        </Panel>
      )}
    </>
  );
}
