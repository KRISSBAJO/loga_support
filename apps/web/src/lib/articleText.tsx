import type { ReactNode } from "react";

// How an article's text is shown. Articles are written in plain text with a
// little structure: "## Heading", "- item", "1. step", **bold**, `code` and
// [a link](https://example.com). It is turned into elements here, never into
// HTML, so nothing an author types can run as markup in a reader's browser.

const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^\s)]+\)|https?:\/\/[^\s<]+[^\s<.,;:!?)\]])/g;
const linkClass = "font-medium text-primary-ink underline underline-offset-2";

function inline(text: string): ReactNode[] {
  return text.split(INLINE).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) {
      return (
        <code key={index} className="rounded bg-sunken px-1 py-0.5 font-mono text-[0.9em]">
          {part.slice(1, -1)}
        </code>
      );
    }
    const named = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    const href = named ? named[2]! : part;
    return (
      <a key={index} href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
        {named ? named[1] : part}
      </a>
    );
  });
}

type Block = { kind: "h2" | "h3" | "p"; text: string } | { kind: "ul" | "ol"; items: string[] };

function blocks(text: string): Block[] {
  const out: Block[] = [];
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trimEnd();
    const last = out[out.length - 1];
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    const step = /^\s*\d+[.)]\s+(.+)$/.exec(line);
    if (line.trim() === "") out.push({ kind: "p", text: "" });
    else if (heading) out.push({ kind: heading[1]!.length === 3 ? "h3" : "h2", text: heading[2]! });
    else if (bullet) {
      if (last?.kind === "ul") last.items.push(bullet[1]!);
      else out.push({ kind: "ul", items: [bullet[1]!] });
    } else if (step) {
      if (last?.kind === "ol") last.items.push(step[1]!);
      else out.push({ kind: "ol", items: [step[1]!] });
    } else if (last?.kind === "p" && last.text !== "") last.text += `\n${line}`;
    else out.push({ kind: "p", text: line });
  }
  return out.filter((block) => block.kind !== "p" || block.text !== "");
}

export function ArticleText({ text }: { text: string }) {
  return (
    <div className="space-y-4 text-[15px] leading-relaxed">
      {blocks(text).map((block, index) => {
        switch (block.kind) {
          case "h2":
            return (
              <h2 key={index} className="pt-2 text-xl font-medium tracking-tight">
                {inline(block.text)}
              </h2>
            );
          case "h3":
            return (
              <h3 key={index} className="pt-1 text-base font-semibold tracking-tight">
                {inline(block.text)}
              </h3>
            );
          case "ul":
            return (
              <ul key={index} className="list-disc space-y-1.5 pl-5">
                {block.items.map((item, at) => (
                  <li key={at}>{inline(item)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={index} className="list-decimal space-y-1.5 pl-5">
                {block.items.map((item, at) => (
                  <li key={at}>{inline(item)}</li>
                ))}
              </ol>
            );
          default:
            return (
              <p key={index} className="whitespace-pre-line">
                {inline(block.text)}
              </p>
            );
        }
      })}
    </div>
  );
}
