import type { ReactNode } from "react";

// Small shared pieces of the product's look, taken from the home page:
// pill buttons, initials avatars, and label/value chips.

export const pillButton =
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-line-strong bg-surface px-4 text-sm font-medium text-ink transition-colors hover:bg-canvas disabled:opacity-60";
export const primaryPill =
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-primary px-4 text-sm font-semibold text-on-primary transition-colors hover:bg-primary-hover disabled:opacity-50";
export const darkPill =
  "inline-flex h-9 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-ink px-4 text-sm font-semibold text-white transition-colors hover:bg-ink/85 disabled:opacity-50";
export const quietButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-xs font-medium text-muted transition-colors hover:bg-ink/5 hover:text-ink disabled:opacity-60";
export const fieldClass =
  "h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm transition-colors placeholder:text-muted";

export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "").replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  return (words[0]![0]! + (words.length > 1 ? words[words.length - 1]![0]! : "")).toUpperCase();
}

const AVATAR_TONE = {
  plain: "border border-line bg-surface text-ink",
  primary: "bg-primary text-on-primary",
  ink: "bg-ink text-white",
  note: "bg-note-line/70 text-note-ink",
  rail: "bg-white/10 text-white",
};
const AVATAR_SIZE = { sm: "size-7 text-[10px]", md: "size-9 text-xs", lg: "size-11 text-sm" };

export function Avatar(props: { name: string | null | undefined; tone?: keyof typeof AVATAR_TONE; size?: keyof typeof AVATAR_SIZE }) {
  return (
    <span
      aria-hidden="true"
      className={`grid shrink-0 place-items-center rounded-full font-semibold tracking-tight ${AVATAR_TONE[props.tone ?? "plain"]} ${AVATAR_SIZE[props.size ?? "md"]}`}
    >
      {initialsOf(props.name)}
    </span>
  );
}

/** "Owner  Tunde": a quiet label with its value, as on the home page's desk. */
export function Chip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-line bg-canvas px-2.5 text-xs leading-none">
      <span className="text-muted">{label}</span>
      <span className="font-semibold text-ink">{children}</span>
    </span>
  );
}

/** A round, icon-only button. Always give it a label. */
export function IconButton(props: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      onClick={props.onClick}
      className={`grid size-9 shrink-0 place-items-center rounded-full transition-colors ${props.className ?? "text-muted hover:bg-ink/5 hover:text-ink"}`}
    >
      {props.children}
    </button>
  );
}

/** A real switch: filled with the accent when on. */
export function Switch(props: { checked: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      onClick={() => props.onChange(!props.checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${props.checked ? "bg-primary" : "bg-line-strong"}`}
    >
      <span
        className={`absolute left-1 top-1 size-5 rounded-full shadow-sm transition-transform ${
          props.checked ? "translate-x-5 bg-on-primary" : "bg-white"
        }`}
      />
    </button>
  );
}

// ---- Queues ---------------------------------------------------------------------------------
// Each queue has a colour, so a mixed list can be sorted by eye. The name is
// always shown with it: the colour is never the only signal.

export const QUEUE_COLORS = {
  plum: { soft: "#F1E8F7", ink: "#5B3A78", dot: "#8B5FB0", label: "Plum" },
  blue: { soft: "#E4EEFB", ink: "#1F4E8C", dot: "#3B7BD4", label: "Blue" },
  teal: { soft: "#DDF3F1", ink: "#0F5E59", dot: "#1E9C93", label: "Teal" },
  green: { soft: "#E3F4E6", ink: "#22613A", dot: "#3C9A5C", label: "Green" },
  amber: { soft: "#FBEFD2", ink: "#7A5306", dot: "#C98A0B", label: "Amber" },
  orange: { soft: "#FCE7DA", ink: "#8A3F12", dot: "#D9702B", label: "Orange" },
  rose: { soft: "#FBE3EA", ink: "#8E2548", dot: "#D2527E", label: "Rose" },
  slate: { soft: "#ECEEF1", ink: "#414956", dot: "#7A8494", label: "Grey" },
} as const;
export type QueueColor = keyof typeof QUEUE_COLORS;
const queueColor = (color: string | null | undefined) => QUEUE_COLORS[(color ?? "slate") as QueueColor] ?? QUEUE_COLORS.slate;

/** A queue's name on its colour. */
export function QueueTag(props: { name: string; color: string | null | undefined }) {
  const tone = queueColor(props.color);
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold" style={{ backgroundColor: tone.soft, color: tone.ink }}>
      <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: tone.dot }} aria-hidden="true" />
      <span className="truncate">{props.name}</span>
    </span>
  );
}

/** Just the dot, for places where the name is already beside it. */
export function QueueDot(props: { color: string | null | undefined; className?: string }) {
  return <span className={`inline-block size-2.5 shrink-0 rounded-full ${props.className ?? ""}`} style={{ backgroundColor: queueColor(props.color).dot }} aria-hidden="true" />;
}
