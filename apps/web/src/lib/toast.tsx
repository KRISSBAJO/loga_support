import { Check, Info, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

// Toasts: short messages that confirm what just happened, without moving the
// page. Call toast.success / toast.error / toast.info from anywhere; one
// <Toaster /> mounted at the root shows them.
//
// What makes them ours: the ring around the icon is the countdown. It drains as
// the toast's time runs out, stops while the pointer or keyboard focus is on
// the stack, and the newest toast sits in front with older ones tucked behind.

type Tone = "success" | "error" | "info" | "loading";

export interface ToastOptions {
  /** A second, quieter line. */
  detail?: string;
  /** One thing the person can do about it, such as Undo. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds on screen. Errors stay longer by default. */
  duration?: number;
}

interface ToastItem extends ToastOptions {
  id: number;
  tone: Tone;
  title: string;
  duration: number;
  leaving: boolean;
}

const DEFAULT_MS: Record<Tone, number> = { success: 4200, info: 5000, error: 7500, loading: 60_000 };
const MAX_VISIBLE = 4;
const EXIT_MS = 220;

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

function push(tone: Tone, title: string, options: ToastOptions = {}): number {
  const id = nextId++;
  items = [...items, { id, tone, title, ...options, duration: options.duration ?? DEFAULT_MS[tone], leaving: false }];
  emit();
  return id;
}

function dismiss(id: number): void {
  if (!items.some((item) => item.id === id && !item.leaving)) return;
  items = items.map((item) => (item.id === id ? { ...item, leaving: true } : item));
  emit();
  window.setTimeout(() => {
    items = items.filter((item) => item.id !== id);
    emit();
  }, EXIT_MS);
}

function update(id: number, tone: Tone, title: string, options: ToastOptions = {}): void {
  items = items.map((item) =>
    item.id === id ? { ...item, tone, title, detail: options.detail, action: options.action, duration: options.duration ?? DEFAULT_MS[tone] } : item,
  );
  emit();
}

export const toast = {
  success: (title: string, options?: ToastOptions) => push("success", title, options),
  error: (title: string, options?: ToastOptions) => push("error", title, options),
  info: (title: string, options?: ToastOptions) => push("info", title, options),
  dismiss,
  /**
   * For a message written as sentences: the first becomes the headline and the
   * rest the quieter line under it.
   */
  say(message: string, tone: "success" | "error" | "info" = "success") {
    const [first, ...rest] = message.split(/(?<=[.?!])\s+/);
    return push(tone, (first ?? message).replace(/\.$/, ""), rest.length > 0 ? { detail: rest.join(" ") } : {});
  },
  /**
   * One toast for something that takes a moment: it shows the work in
   * progress, then becomes the outcome.
   */
  async promise<T>(work: Promise<T>, text: { loading: string; success: string | ((value: T) => string); error: string | ((caught: unknown) => string) }): Promise<T> {
    const id = push("loading", text.loading);
    try {
      const value = await work;
      update(id, "success", typeof text.success === "function" ? text.success(value) : text.success);
      return value;
    } catch (caught) {
      update(id, "error", typeof text.error === "function" ? text.error(caught) : text.error);
      throw caught;
    }
  },
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => items;

const ICON = { success: Check, error: TriangleAlert, info: Info, loading: LoaderCircle };
const ICON_TONE: Record<Tone, string> = {
  success: "bg-primary text-on-primary",
  error: "bg-danger text-white",
  info: "bg-white/15 text-white",
  loading: "bg-white/15 text-white",
};
const RING_TONE: Record<Tone, string> = {
  success: "stroke-primary",
  error: "stroke-[#ff9c8f]",
  info: "stroke-white/70",
  loading: "stroke-transparent",
};
// The ring's circumference, for a radius of 17 in a 40-unit box.
const RING = 2 * Math.PI * 17;

/** Mount once, at the root. */
export function Toaster() {
  const all = useSyncExternalStore(subscribe, snapshot, snapshot);
  const [paused, setPaused] = useState(false);
  // Each toast's own height, so the stack can fan out without overlapping when it is opened.
  const [heights, setHeights] = useState<Record<number, number>>({});
  const measured = useCallback(
    (id: number, height: number) => setHeights((current) => (current[id] === height ? current : { ...current, [id]: height })),
    [],
  );
  // Newest last in the store; newest first on screen.
  const visible = all.slice(-MAX_VISIBLE).reverse();
  let lift = 0;
  const lifts = visible.map((item) => {
    const mine = lift;
    lift += (heights[item.id] ?? 64) + 8;
    return mine;
  });

  return (
    <section
      aria-label="Notifications"
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      // Full width so the stack inside has a width to take; it lets clicks through everywhere but on a toast.
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 sm:justify-end sm:p-6"
    >
      <ol
        className={`toast-stack relative w-full max-w-sm ${paused ? "toast-stack-open" : ""}`}
        // Tall enough to cover the opened stack, so moving between toasts does not close it.
        style={{ height: visible.length === 0 ? 0 : paused ? lift : (heights[visible[0]!.id] ?? 64) }}
      >
        {visible.map((item, index) => (
          <Toast key={item.id} item={item} index={index} lift={lifts[index]!} paused={paused} onHeight={measured} />
        ))}
      </ol>
    </section>
  );
}

function Toast(props: { item: ToastItem; index: number; lift: number; paused: boolean; onHeight: (id: number, height: number) => void }) {
  const { item, index, paused, onHeight } = props;
  const Icon = ICON[item.tone];
  const remaining = useRef(item.duration);
  const started = useRef(0);
  const element = useRef<HTMLLIElement>(null);

  useLayoutEffect(() => {
    if (element.current) onHeight(item.id, element.current.offsetHeight);
  }, [item.id, item.title, item.detail, item.action, onHeight]);

  // Reset the clock whenever the toast changes into something else (loading to done).
  useEffect(() => {
    remaining.current = item.duration;
  }, [item.duration, item.tone]);

  useEffect(() => {
    if (paused || item.leaving || item.tone === "loading") return;
    started.current = Date.now();
    const timer = window.setTimeout(() => dismiss(item.id), remaining.current);
    return () => {
      window.clearTimeout(timer);
      remaining.current = Math.max(600, remaining.current - (Date.now() - started.current));
    };
  }, [paused, item.leaving, item.tone, item.duration, item.id]);

  return (
    <li
      ref={element}
      role={item.tone === "error" ? "alert" : "status"}
      data-leaving={item.leaving}
      className="toast pointer-events-auto absolute inset-x-0 bottom-0 flex items-start gap-3 rounded-2xl bg-ink p-3.5 pr-3 text-sm text-white shadow-lift ring-1 ring-white/10"
      style={{ "--toast-index": index, "--toast-lift": `${props.lift}px` } as React.CSSProperties}
    >
      <span className="relative grid size-10 shrink-0 place-items-center">
        <svg viewBox="0 0 40 40" className="absolute inset-0 -rotate-90" aria-hidden="true">
          <circle cx="20" cy="20" r="17" fill="none" strokeWidth="2" className="stroke-white/10" />
          {item.tone !== "loading" && (
            <circle
              key={`${item.tone}-${item.duration}`}
              cx="20"
              cy="20"
              r="17"
              fill="none"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={RING}
              className={`toast-ring ${RING_TONE[item.tone]}`}
              style={{ animationDuration: `${item.duration}ms`, animationPlayState: paused ? "paused" : "running", "--toast-ring": RING } as React.CSSProperties}
            />
          )}
        </svg>
        <span className={`grid size-7 place-items-center rounded-full ${ICON_TONE[item.tone]}`}>
          <Icon size={15} className={item.tone === "loading" ? "animate-spin" : ""} aria-hidden="true" />
        </span>
      </span>

      <div className="min-w-0 flex-1 self-center">
        <p className="font-medium leading-snug">{item.title}</p>
        {item.detail && <p className="mt-0.5 leading-snug text-white/65">{item.detail}</p>}
      </div>

      {item.action && (
        <button
          type="button"
          onClick={() => {
            item.action!.onClick();
            dismiss(item.id);
          }}
          className="shrink-0 self-center rounded-full bg-white/12 px-3 py-1.5 text-xs font-semibold transition-colors hover:bg-white/20 focus-visible:outline-white"
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => dismiss(item.id)}
        className="grid size-7 shrink-0 place-items-center self-center rounded-full text-white/50 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-white"
      >
        <X size={14} aria-hidden="true" />
      </button>
    </li>
  );
}
