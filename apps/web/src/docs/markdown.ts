// A small Markdown reader for the docs, so the pages can be written (or taken
// from docs/api/agent-api.md) as plain Markdown and still be shown as the
// product's own elements. It turns text into blocks; rendering is in
// MarkdownView.tsx. It never produces HTML, so nothing in a page can run.
//
// Understood: # headings, paragraphs, - and 1. lists (nested by indent),
// ``` fences (with an optional title="…"), | tables |, > quotes and
// > [!NOTE] / [!TIP] / [!WARNING] callouts, --- rules, and two directives:
//   :::cards            a grid of links, one "- [Title](/docs/…) Text" per line
//   :::endpoint POST /v1/tickets   a method and path, shown as a badge

export type Block =
  | { type: "heading"; level: 2 | 3 | 4; text: string; id: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; start: number; items: Block[][] }
  | { type: "code"; lang: string; title: string | null; code: string }
  | { type: "codegroup"; blocks: { lang: string; title: string; code: string }[] }
  | { type: "table"; head: string[]; rows: string[][] }
  | { type: "callout"; kind: "note" | "tip" | "warning"; blocks: Block[] }
  | { type: "cards"; items: { title: string; href: string; text: string }[] }
  | { type: "endpoint"; method: string; path: string }
  | { type: "rule" };

/** GitHub's way of turning a heading into an anchor, so links written for GitHub still land. */
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

const LIST_ITEM = /^(\s*)([-*]|\d+[.)])\s+(.*)$/;
const FENCE = /^(\s*)(```|~~~)\s*([\w+-]*)\s*(.*)$/;

function isBlockStart(line: string): boolean {
  return /^#{1,4}\s/.test(line) || FENCE.test(line) || /^\s*>/.test(line) || /^\s*\|/.test(line) || /^:::/.test(line) || /^-{3,}\s*$/.test(line) || LIST_ITEM.test(line);
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  // Split on pipes that are not inside `code` and not escaped.
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const char = row[i]!;
    if (char === "\\" && row[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }
    if (char === "`") inCode = !inCode;
    if (char === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function titleOf(info: string): string | null {
  const match = /title="([^"]*)"/.exec(info);
  return match ? match[1]! : null;
}

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  return parseLines(lines);
}

function parseLines(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (!line.trim()) {
      i++;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.max(2, heading[1]!.length) as 2 | 3 | 4;
      const text = heading[2]!;
      blocks.push({ type: "heading", level, text, id: slugify(text) });
      i++;
      continue;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      const indent = fence[1]!.length;
      const marker = fence[2]!;
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.trim().startsWith(marker)) {
        code.push(lines[i]!.slice(Math.min(indent, lines[i]!.length - lines[i]!.trimStart().length)));
        i++;
      }
      i++;
      const block = { type: "code" as const, lang: fence[3] || "text", title: titleOf(fence[4] ?? ""), code: code.join("\n") };
      // Fences with titles that follow each other become one block with tabs: a request and its answer.
      const previous = blocks[blocks.length - 1];
      if (block.title && previous?.type === "code" && previous.title) {
        blocks[blocks.length - 1] = {
          type: "codegroup",
          blocks: [
            { lang: previous.lang, title: previous.title, code: previous.code },
            { lang: block.lang, title: block.title, code: block.code },
          ],
        };
      } else if (block.title && previous?.type === "codegroup") {
        previous.blocks.push({ lang: block.lang, title: block.title, code: block.code });
      } else {
        blocks.push(block);
      }
      continue;
    }

    if (/^-{3,}\s*$/.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }

    const directive = /^:::(\w+)\s*(.*)$/.exec(line);
    if (directive) {
      const name = directive[1]!;
      const argument = directive[2]!.trim();
      if (name === "endpoint") {
        const [method = "GET", ...rest] = argument.split(/\s+/);
        blocks.push({ type: "endpoint", method: method.toUpperCase(), path: rest.join(" ") });
        i++;
        continue;
      }
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== ":::") body.push(lines[i++]!);
      i++;
      if (name === "cards") {
        const items = body
          .map((entry) => /^\s*[-*]\s+\[([^\]]+)\]\(([^)]+)\)\s*[—–-]?\s*(.*)$/.exec(entry))
          .filter((match): match is RegExpExecArray => match !== null)
          .map((match) => ({ title: match[1]!, href: match[2]!, text: match[3]! }));
        blocks.push({ type: "cards", items });
      } else if (name === "note" || name === "tip" || name === "warning") {
        blocks.push({ type: "callout", kind: name, blocks: parseLines(body) });
      } else {
        blocks.push(...parseLines(body));
      }
      continue;
    }

    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) body.push(lines[i++]!.replace(/^\s*>\s?/, ""));
      let kind: "note" | "tip" | "warning" = "note";
      const marker = /^\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]\s*$/i.exec(body[0] ?? "");
      if (marker) {
        const name = marker[1]!.toLowerCase();
        kind = name === "tip" ? "tip" : name === "warning" || name === "caution" ? "warning" : "note";
        body.shift();
      }
      blocks.push({ type: "callout", kind, blocks: parseLines(body) });
      continue;
    }

    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1]!)) {
      const head = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(splitRow(lines[i++]!));
      blocks.push({ type: "table", head, rows });
      continue;
    }

    const item = LIST_ITEM.exec(line);
    if (item) {
      const baseIndent = item[1]!.length;
      const ordered = /\d/.test(item[2]!);
      const start = ordered ? parseInt(item[2]!, 10) : 1;
      const items: Block[][] = [];
      while (i < lines.length) {
        const current = LIST_ITEM.exec(lines[i]!);
        if (!current || current[1]!.length !== baseIndent || /\d/.test(current[2]!) !== ordered) break;
        const body: string[] = [current[3]!];
        i++;
        // The item continues over indented lines, and over plain lines that follow without a gap.
        while (i < lines.length) {
          const next = lines[i]!;
          if (!next.trim()) {
            const after = lines[i + 1];
            if (after !== undefined && after.length - after.trimStart().length > baseIndent && after.trim()) {
              body.push("");
              i++;
              continue;
            }
            break;
          }
          const indent = next.length - next.trimStart().length;
          if (indent > baseIndent) {
            body.push(next.slice(Math.min(next.length - next.trimStart().length, baseIndent + 2)));
            i++;
            continue;
          }
          if (isBlockStart(next)) break;
          body.push(next.trim());
          i++;
        }
        items.push(parseItem(body));
        // A blank line between two items of the same list keeps the list going.
        if (i < lines.length && !lines[i]!.trim()) {
          const after = lines[i + 1];
          const again = after !== undefined ? LIST_ITEM.exec(after) : null;
          if (again && again[1]!.length === baseIndent && /\d/.test(again[2]!) === ordered) i++;
        }
      }
      blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    const paragraph: string[] = [line.trim()];
    i++;
    while (i < lines.length && lines[i]!.trim() && !isBlockStart(lines[i]!)) paragraph.push(lines[i++]!.trim());
    blocks.push({ type: "paragraph", text: paragraph.join(" ") });
  }

  return blocks;
}

// An item's first lines are its text; anything that starts a block of its own (a nested list, code) follows.
function parseItem(body: string[]): Block[] {
  const first: string[] = [];
  let k = 0;
  while (k < body.length && body[k]!.trim() && !(k > 0 && isBlockStart(body[k]!))) first.push(body[k++]!.trim());
  const rest = parseLines(body.slice(k));
  return [{ type: "paragraph", text: first.join(" ") }, ...rest];
}

/** The text of a block as words, for search. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
}
