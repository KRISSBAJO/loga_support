import agentApiSource from "../../../../docs/api/agent-api.md?raw";
import { BRAND_NAME } from "../lib/brand.tsx";
import { parseMarkdown, plainText, slugify, type Block } from "./markdown.ts";

// Every page of the docs, from two sources:
//   - the Markdown files in ./content, one page each, with a few lines of
//     front matter (title, description, group, order, readme);
//   - docs/api/agent-api.md, the published agent API contract, cut into one
//     page per numbered section as it stands. Nothing of it is copied here, so
//     the reference can never fall behind the contract.
// `pnpm --filter @logaxp/web docs:check` checks the pages against README.md and
// the API's routes.

export const GROUPS = ["Get started", "Use the desk", "Run your workspace", "Build", "Agent API reference"] as const;
export type Group = (typeof GROUPS)[number];

export interface DocPage {
  /** The address after /docs/, "" for the first page. */
  path: string;
  title: string;
  /** A shorter name for the sidebar. */
  nav: string;
  description: string;
  group: Group;
  order: number;
  /** The page's Markdown, with {{workspace}}-style placeholders still in it. */
  markdown: string;
  /** Where the words come from, said at the foot of the page. */
  source: string;
  layout: "home" | "page";
}

const files = import.meta.glob("./content/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

function frontMatter(raw: string): { data: Record<string, string>; body: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!match) return { data: {}, body: raw };
  const data: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^(\w+):\s*(.*)$/.exec(line);
    if (field) data[field[1]!] = field[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  return { data, body: raw.slice(match[0].length) };
}

const written: DocPage[] = Object.entries(files).map(([file, raw]) => {
  const { data, body } = frontMatter(raw);
  const path = file.replace(/^\.\/content\//, "").replace(/\.md$/, "").replace(/(^|\/)index$/, "");
  const group = (GROUPS as readonly string[]).includes(data.group ?? "") ? (data.group as Group) : "Get started";
  return {
    path,
    title: data.title ?? path,
    nav: data.nav ?? data.title ?? path,
    description: data.description ?? "",
    group,
    order: Number(data.order ?? 99),
    markdown: body,
    source: data.readme ? "README.md" : "",
    layout: data.layout === "home" ? "home" : "page",
  };
});

// ---- The agent API contract, one page per section ----

const AGENT_BASE = "reference/agent-api";

/** Applies `change` to the words outside `code` and outside fenced blocks. */
function outsideCode(markdown: string, change: (text: string) => string): string {
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      return line
        .split(/(`+[^`]*`+)/)
        .map((part, index) => (index % 2 === 1 ? part : change(part)))
        .join("");
    })
    .join("\n");
}

interface ApiSection {
  number: number;
  heading: string;
  title: string;
  slug: string;
  body: string;
}

function readAgentApi(source: string) {
  const text = source.replace(/\r\n?/g, "\n");
  const parts = text.split(/^## /m);
  const preamble = parts[0]!;
  const sections: ApiSection[] = [];
  for (const part of parts.slice(1)) {
    const newline = part.indexOf("\n");
    const heading = part.slice(0, newline).trim();
    const numbered = /^(\d+)\.\s+(.*)$/.exec(heading);
    if (!numbered) continue; // "Contents": the sidebar does that job.
    const title = numbered[2]!;
    sections.push({ number: Number(numbered[1]), heading, title, slug: slugify(title.split(":")[0]!), body: part.slice(newline + 1) });
  }

  // Where each heading of the contract went, so its own links (#5-requests, #list) still land.
  const anchors = new Map<string, string>();
  for (const section of sections) {
    const page = `/docs/${AGENT_BASE}/${section.slug}`;
    anchors.set(slugify(section.heading), page);
    for (const sub of section.body.matchAll(/^#{3,4}\s+(.*)$/gm)) {
      const id = slugify(sub[1]!);
      if (!anchors.has(id)) anchors.set(id, `${page}#${id}`);
    }
  }
  const byNumber = new Map(sections.map((section) => [section.number, `/docs/${AGENT_BASE}/${section.slug}`]));

  const tidy = (markdown: string) =>
    outsideCode(markdown, (words) =>
      words
        // The product's name as it is now; names in code (headers, globals) are left as they are.
        .replace(/\bLogaSupport\b(?![-.\w])/g, BRAND_NAME)
        // "section 18" becomes a link to that section's page.
        .replace(/(?<!\[)\b(section|Section) (\d+)\b(?![^[]*\])/g, (whole, word: string, number: string) => {
          const page = byNumber.get(Number(number));
          return page ? `[${word} ${number}](${page})` : whole;
        }),
    ).replace(/\]\(#([^)]+)\)/g, (whole, id: string) => {
      const page = anchors.get(id);
      return page ? `](${page})` : whole;
    });

  // Inside a page the section's own title is the page title, so its headings move up a level.
  const pages: DocPage[] = sections.map((section) => ({
    path: `${AGENT_BASE}/${section.slug}`,
    title: section.title,
    nav: section.title.split(":")[0]!,
    description: "",
    group: "Agent API reference",
    order: section.number,
    markdown: tidy(section.body.replace(/^###(#?)\s/gm, "##$1 ")),
    source: `docs/api/agent-api.md, section ${section.number}`,
    layout: "page",
  }));

  const intro = tidy(preamble.replace(/^# .*\n/, ""));
  const cards = sections.map((section) => `- [${section.number}. ${section.title.split(":")[0]}](/docs/${AGENT_BASE}/${section.slug})`).join("\n");
  pages.unshift({
    path: AGENT_BASE,
    title: "Agent API",
    nav: "Overview",
    description: "The contract the web desk and the mobile app build against: signing in, working requests, collaboration, alerts, on call and the calendar.",
    group: "Agent API reference",
    order: 0,
    markdown: `${intro}\n\n## Sections\n\n:::cards\n${cards}\n:::\n`,
    source: "docs/api/agent-api.md",
    layout: "page",
  });
  return pages;
}

const generated = readAgentApi(agentApiSource);

export const PAGES: DocPage[] = [...written, ...generated].sort(
  (a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order || a.title.localeCompare(b.title),
);

export const pageByPath = new Map(PAGES.map((page) => [page.path, page]));

export function hrefOf(page: DocPage): string {
  return page.path ? `/docs/${page.path}` : "/docs";
}

// ---- Placeholders ----

export interface Placeholders {
  workspace: string;
  origin: string;
  help: string;
}

export function usesPlaceholders(page: DocPage): boolean {
  return /\{\{(workspace|origin|help)\}\}/.test(page.markdown);
}

export function fill(markdown: string, values: Placeholders): string {
  return markdown.replace(/\{\{(workspace|origin|help|brand)\}\}/g, (_, name: string) => (name === "brand" ? BRAND_NAME : values[name as keyof Placeholders]));
}

// ---- Outline and search ----

export interface Heading {
  id: string;
  text: string;
  level: number;
}

export function headingsOf(blocks: Block[]): Heading[] {
  return blocks.filter((block): block is Extract<Block, { type: "heading" }> => block.type === "heading" && block.level <= 3).map((block) => ({ id: block.id, text: plainText(block.text), level: block.level }));
}

export interface SearchEntry {
  page: DocPage;
  heading: string | null;
  id: string | null;
  text: string;
}

function blockText(block: Block): string {
  switch (block.type) {
    case "paragraph":
      return plainText(block.text);
    case "list":
      return block.items.map((item) => item.map(blockText).join(" ")).join(" ");
    case "table":
      return [block.head, ...block.rows].map((row) => row.map(plainText).join(" ")).join(" ");
    case "callout":
      return block.blocks.map(blockText).join(" ");
    case "endpoint":
      return `${block.method} ${block.path}`;
    case "code":
      return block.lang === "http" ? block.code.split("\n")[0]! : "";
    default:
      return "";
  }
}

const defaults: Placeholders = { workspace: "your-workspace", origin: "https://app.example.com", help: "https://your-workspace.help.example.com" };

export const SEARCH_INDEX: SearchEntry[] = PAGES.flatMap((page) => {
  const entries: SearchEntry[] = [{ page, heading: null, id: null, text: page.description }];
  for (const block of parseMarkdown(fill(page.markdown, defaults))) {
    if (block.type === "heading") {
      entries.push({ page, heading: plainText(block.text), id: block.id, text: "" });
      continue;
    }
    const last = entries[entries.length - 1]!;
    last.text = `${last.text} ${blockText(block)}`.trim();
  }
  return entries;
});

export interface SearchResult {
  entry: SearchEntry;
  score: number;
  snippet: string;
}

const STOPWORDS = new Set(["a", "an", "the", "of", "to", "in", "on", "at", "for", "and", "or", "is", "it", "be", "by", "with", "my", "i", "how", "do", "can"]);

/** The words of a query worth looking for. */
export function searchTerms(query: string): string[] {
  const all = query.toLowerCase().split(/\s+/).filter((term) => term.length > 1 || /\d/.test(term));
  const meaningful = all.filter((term) => !STOPWORDS.has(term));
  return meaningful.length > 0 ? meaningful : all;
}

export function search(query: string, limit = 12): SearchResult[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return [];
  const results: SearchResult[] = [];
  for (const entry of SEARCH_INDEX) {
    const title = entry.page.title.toLowerCase();
    const heading = (entry.heading ?? "").toLowerCase();
    const text = entry.text.toLowerCase();
    let score = 0;
    let all = true;
    for (const term of terms) {
      const inTitle = title.includes(term);
      const inHeading = heading.includes(term);
      const inText = text.includes(term);
      if (!inTitle && !inHeading && !inText) {
        all = false;
        break;
      }
      score += (inTitle ? (entry.heading ? 2 : 12) : 0) + (inHeading ? 8 : 0) + (inText ? 1 + Math.min(3, text.split(term).length - 2) * 0.3 : 0);
    }
    if (!all) continue;
    if (title.startsWith(terms[0]!) && !entry.heading) score += 6;
    if (entry.page.group === "Agent API reference") score -= 0.5;
    results.push({ entry, score, snippet: snippetOf(entry.text, terms) });
  }
  return results.sort((a, b) => b.score - a.score).slice(0, limit);
}

function snippetOf(text: string, terms: string[]): string {
  const lower = text.toLowerCase();
  const at = Math.min(...terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0));
  if (!Number.isFinite(at)) return text.slice(0, 140);
  const start = Math.max(0, at - 50);
  const end = Math.min(text.length, at + 110);
  return `${start > 0 ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

// ---- Old addresses ----

/** The single-page guide that was at /docs had these anchors; links to them still arrive. */
export const LEGACY_ANCHORS: Record<string, string> = {
  overview: "/docs/build/connect",
  credentials: "/docs/build/connect#credentials",
  "create-a-request": "/docs/build/connect#create-a-request",
  "verified-context": "/docs/build/connect#verified-context",
  "transaction-counts": "/docs/build/connect#transaction-counts",
  "identity-tokens": "/docs/build/help-center#identity-tokens",
  "help-center-link": "/docs/build/help-center#open-the-help-center",
  widget: "/docs/build/help-center#web-widget",
  mobile: "/docs/build/help-center#mobile-apps",
  queues: "/docs/guides/queues#topics-route-requests",
  webhooks: "/docs/build/webhooks",
  errors: "/docs/build/errors",
};
