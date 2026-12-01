import { ChevronDown, ChevronUp, Search, UsersRound } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NavItem } from "./Rail.tsx";

// The team queues in the inbox rail. A few queues are simply listed. Past
// SHOWN, the rail lists the first ones (and always the open one) with a row
// that shows the rest, remembered between visits. When the rail is narrow,
// all queues sit behind one button that opens a picker beside the rail.

export interface Queue {
  id: string;
  name: string;
  color: string;
  open_count: number;
}

const SHOWN = 3;
/** Past this many, the picker gets a field to narrow it down. */
const FIND_FROM = 7;
const OPEN_KEY = "logarelay.rail.queues-open";

function readOpen() {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function TeamQueues({ queues, activeId, collapsed, onChoose }: {
  queues: Queue[];
  activeId: string | null;
  collapsed: boolean;
  onChoose: (id: string) => void;
}) {
  const [showAll, setShowAll] = useState(readOpen);

  if (collapsed && queues.length > 1) return <QueuePicker queues={queues} activeId={activeId} onChoose={onChoose} />;

  const long = queues.length > SHOWN;
  let shown = queues;
  if (long && !showAll) {
    shown = queues.slice(0, SHOWN);
    const active = queues.find((queue) => queue.id === activeId);
    if (active && !shown.includes(active)) shown = [...queues.slice(0, SHOWN - 1), active];
  }
  const hidden = queues.filter((queue) => !shown.includes(queue));
  const waitingHidden = hidden.reduce((sum, queue) => sum + queue.open_count, 0);

  function toggle() {
    setShowAll((current) => {
      try {
        window.localStorage.setItem(OPEN_KEY, current ? "0" : "1");
      } catch {
        // Not remembered, which is fine.
      }
      return !current;
    });
  }

  return (
    <div className="space-y-0.5">
      {shown.map((queue) => (
        <NavItem
          key={queue.id}
          collapsed={collapsed}
          icon={UsersRound}
          label={queue.name}
          count={queue.open_count}
          active={queue.id === activeId}
          onClick={() => onChoose(queue.id)}
        />
      ))}
      {long && !collapsed && (
        <button
          type="button"
          onClick={toggle}
          data-keeps-drawer
          aria-expanded={showAll}
          className="flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] font-medium text-muted transition-colors hover:bg-ink/[0.05] hover:text-ink"
        >
          {showAll ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
          <span className="flex-1">{showAll ? "Show fewer" : `${hidden.length} more ${hidden.length === 1 ? "queue" : "queues"}`}</span>
          {!showAll && waitingHidden > 0 && <span className="text-xs tabular-nums">{waitingHidden}</span>}
        </button>
      )}
    </div>
  );
}

/** One button for every queue, opening a list beside the narrow rail. */
function QueuePicker({ queues, activeId, onChoose }: { queues: Queue[]; activeId: string | null; onChoose: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [find, setFind] = useState("");
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const waiting = queues.reduce((sum, queue) => sum + queue.open_count, 0);
  const activeQueue = queues.find((queue) => queue.id === activeId);

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const box = button.current.getBoundingClientRect();
    const height = Math.min(420, 56 + queues.length * 36 + (queues.length >= FIND_FROM ? 44 : 0));
    setPlace({ top: Math.max(12, Math.min(box.top - 8, window.innerHeight - height - 12)), left: box.right + 14 });
  }, [open, queues.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const words = find.trim().toLowerCase();
  const listed = words ? queues.filter((queue) => queue.name.toLowerCase().includes(words)) : queues;

  function choose(id: string) {
    setOpen(false);
    setFind("");
    onChoose(id);
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Team queues${activeQueue ? `, ${activeQueue.name} open` : ""}${waiting ? `, ${waiting} waiting` : ""}`}
        title="Team queues"
        className={`relative mx-auto grid size-9 place-items-center rounded-lg transition-colors ${
          activeQueue || open ? "bg-ink/[0.09] text-ink" : "text-ink/80 hover:bg-ink/[0.05] hover:text-ink"
        }`}
      >
        <UsersRound size={17} aria-hidden="true" />
        {waiting > 0 && (
          <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-ink px-1 text-[10px] font-semibold leading-none tabular-nums text-white">
            {waiting}
          </span>
        )}
      </button>
      {open && place && createPortal(
        <div
          ref={panel}
          role="dialog"
          aria-label="Team queues"
          style={{ top: place.top, left: place.left }}
          className="fixed z-50 flex max-h-[420px] w-64 flex-col overflow-hidden rounded-2xl border border-line bg-surface p-2 text-sm shadow-2xl"
        >
          <p className="px-2.5 pb-1.5 pt-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted">Team queues</p>
          {queues.length >= FIND_FROM && (
            <label className="mx-1 mb-1.5 flex h-9 items-center gap-2 rounded-xl border border-line px-2.5 text-muted focus-within:border-line-strong">
              <Search size={14} aria-hidden="true" />
              <input
                autoFocus
                value={find}
                onChange={(event) => setFind(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && listed[0]) choose(listed[0].id);
                }}
                placeholder="Find a queue"
                aria-label="Find a queue"
                className="min-w-0 flex-1 bg-transparent text-[13px] text-ink outline-none focus-visible:outline-none placeholder:text-muted"
              />
            </label>
          )}
          <div className="quiet-scroll min-h-0 flex-1 space-y-0.5 overflow-y-auto">
            {listed.map((queue) => (
              <NavItem
                key={queue.id}
                icon={UsersRound}
                label={queue.name}
                count={queue.open_count}
                active={queue.id === activeId}
                onClick={() => choose(queue.id)}
              />
            ))}
            {listed.length === 0 && <p className="px-2.5 py-3 text-[13px] text-muted">No queue called “{find.trim()}”.</p>}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
