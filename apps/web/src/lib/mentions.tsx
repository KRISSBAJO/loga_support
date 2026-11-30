import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

// Mentions. In stored text a mention is @[Name](member:<id>) or
// @[Team](team:<id>), so a name that merely follows an @ is never one. In the
// box someone types in, it reads as plain @Name; what they picked is turned
// into the stored form when the text is sent.

const MENTION = /@\[([^\]\n]{1,80})\]\((member|team):([0-9a-f-]{36})\)/g;

/** Text with its mentions as plain names, for a one-line preview. */
export const plainMentions = (text: string): string => text.replace(MENTION, "@$1");

export interface Mentionable {
  kind: "member" | "team";
  id: string;
  name: string;
}

/** Text with its mentions shown as names. `me` marks the reader's own. */
export function MentionText({ text, me }: { text: string; me?: string | undefined }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(MENTION)) {
    if (match.index > last) parts.push(text.slice(last, match.index));
    const mine = match[2] === "member" && match[3] === me;
    parts.push(
      <span key={match.index} className={`rounded px-1 font-medium ${mine ? "bg-note text-note-ink" : "bg-primary-soft text-primary-ink"}`}>
        @{match[1]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

/** What the box holds, as it is stored: each name that was picked becomes a mention. Longest names first, so "Ada O" is not cut to "Ada". */
export function withMentions(text: string, picked: Mentionable[]): string {
  let out = text;
  for (const entry of [...picked].sort((x, y) => y.name.length - x.name.length)) {
    out = out.split(`@${entry.name}`).join(`@[${entry.name}](${entry.kind}:${entry.id})`);
  }
  return out;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** Everyone and every team that can be mentioned here. */
  people: Mentionable[];
  picked: Mentionable[];
  onPicked: (picked: Mentionable[]) => void;
  /** Sends on Ctrl or Cmd with Enter. */
  onSubmit?: (() => void) | undefined;
  placeholder?: string | undefined;
  rows?: number | undefined;
  className?: string | undefined;
  label: string;
  disabled?: boolean | undefined;
  autoFocus?: boolean | undefined;
}

/** A text box where typing @ offers the people and teams that can be mentioned. */
export function MentionArea(props: Props) {
  const box = useRef<HTMLTextAreaElement>(null);
  /** The @word being typed at the cursor, and where it starts. */
  const [asking, setAsking] = useState<{ word: string; at: number } | null>(null);
  const [chosen, setChosen] = useState(0);

  const offered = useMemo(() => {
    if (!asking) return [];
    const word = asking.word.toLowerCase();
    return props.people.filter((entry) => entry.name.toLowerCase().includes(word)).slice(0, 6);
  }, [asking, props.people]);

  function read(value: string, cursor: number) {
    const before = value.slice(0, cursor);
    const found = /(^|\s)@([^\s@]{0,30})$/.exec(before);
    setAsking(found ? { word: found[2]!, at: cursor - found[2]!.length - 1 } : null);
    setChosen(0);
  }

  function pick(entry: Mentionable) {
    if (!asking) return;
    const cursor = box.current?.selectionStart ?? props.value.length;
    const next = `${props.value.slice(0, asking.at)}@${entry.name} ${props.value.slice(cursor)}`;
    props.onChange(next);
    if (!props.picked.some((other) => other.id === entry.id)) props.onPicked([...props.picked, entry]);
    setAsking(null);
    const place = asking.at + entry.name.length + 2;
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(place, place);
    });
  }

  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (asking && offered.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setChosen((chosen + (event.key === "ArrowDown" ? 1 : offered.length - 1)) % offered.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        pick(offered[chosen]!);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setAsking(null);
        return;
      }
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && props.onSubmit) {
      event.preventDefault();
      props.onSubmit();
    }
  }

  return (
    <div className="relative">
      <textarea
        ref={box}
        aria-label={props.label}
        aria-autocomplete="list"
        aria-expanded={asking !== null && offered.length > 0}
        rows={props.rows ?? 3}
        className={props.className}
        value={props.value}
        placeholder={props.placeholder}
        disabled={props.disabled}
        autoFocus={props.autoFocus}
        onChange={(event) => {
          props.onChange(event.target.value);
          read(event.target.value, event.target.selectionStart);
        }}
        onKeyDown={onKey}
        onClick={(event) => read(event.currentTarget.value, event.currentTarget.selectionStart)}
        onBlur={() => window.setTimeout(() => setAsking(null), 120)}
      />
      {asking && offered.length > 0 && (
        <ul role="listbox" aria-label="People and teams to mention" className="absolute bottom-full left-0 z-20 mb-1 w-64 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-card">
          {offered.map((entry, index) => (
            <li key={`${entry.kind}:${entry.id}`} role="option" aria-selected={index === chosen}>
              <button
                type="button"
                // Before the box loses focus, so the pick lands.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(entry);
                }}
                className={`flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left ${index === chosen ? "bg-primary-soft" : "hover:bg-canvas"}`}
              >
                <span className="truncate font-medium">{entry.name}</span>
                <span className="shrink-0 text-xs text-muted">{entry.kind === "team" ? "Team" : "Person"}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
