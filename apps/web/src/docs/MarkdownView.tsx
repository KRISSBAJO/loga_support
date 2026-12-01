import { ArrowUpRight, Check, Copy, Info, Lightbulb, Link2, TriangleAlert } from "lucide-react";
import { Fragment, useState, type MouseEvent, type ReactNode } from "react";
import type { Block } from "./markdown.ts";

// Shows the blocks read by markdown.ts as the product's own elements.

export interface LinkContext {
  /** Opens a page of the docs without reloading. */
  navigate: (href: string) => void;
}

function isInternal(href: string) {
  return href.startsWith("/docs");
}

export function DocLink({ href, children, context, className }: { href: string; children: ReactNode; context: LinkContext; className?: string }) {
  const external = /^https?:\/\//.test(href) && !href.startsWith(window.location.origin);
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!isInternal(href) || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    context.navigate(href);
  };
  return (
    <a
      href={href}
      onClick={onClick}
      className={className ?? "font-medium text-primary-ink underline decoration-primary/60 decoration-[1.5px] underline-offset-[3px] transition-colors hover:decoration-primary-ink"}
      {...(external ? { target: "_blank", rel: "noreferrer" } : {})}
    >
      {children}
      {external && <ArrowUpRight size={12} className="ml-0.5 inline align-[-1px]" aria-hidden="true" />}
    </a>
  );
}

const INLINE = /(`+)([\s\S]*?)\1|\*\*([\s\S]+?)\*\*|(?<![\w*])\*(?!\s)([^*]+?)\*(?![\w*])|\[([^\]]+)\]\(([^)\s]+)\)|<(https?:\/\/[^>\s]+)>/g;

export function Inline({ text, context }: { text: string; context: LinkContext }): ReactNode {
  const parts: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) parts.push(text.slice(last, index));
    if (match[1]) {
      parts.push(
        <code key={key++} className="rounded-md border border-line bg-canvas px-[0.35em] py-[0.1em] font-mono text-[0.86em] text-ink [overflow-wrap:anywhere]">
          {match[2]!.trim()}
        </code>,
      );
    } else if (match[3]) {
      parts.push(
        <strong key={key++} className="font-semibold text-ink">
          <Inline text={match[3]} context={context} />
        </strong>,
      );
    } else if (match[4]) {
      parts.push(
        <em key={key++}>
          <Inline text={match[4]} context={context} />
        </em>,
      );
    } else if (match[5]) {
      parts.push(
        <DocLink key={key++} href={match[6]!} context={context}>
          <Inline text={match[5]} context={context} />
        </DocLink>,
      );
    } else if (match[7]) {
      parts.push(
        <DocLink key={key++} href={match[7]} context={context}>
          {match[7]}
        </DocLink>,
      );
    }
    last = index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
}

// ---- Code ----

type Rule = [string, RegExp];

const JSON_RULES: Rule[] = [
  ["key", /"(?:\\.|[^"\\])*"(?=\s*:)/],
  ["str", /"(?:\\.|[^"\\])*"/],
  ["kw", /\b(?:true|false|null)\b/],
  ["num", /-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b/],
  ["dim", /\.\.\.|…|[{}[\],:|]/],
];

const RULES: Record<string, Rule[]> = {
  json: JSON_RULES,
  js: [
    ["com", /\/\/.*|\/\*[\s\S]*?\*\//],
    ["str", /`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/],
    ["kw", /\b(?:import|from|export|default|async|await|function|return|const|let|var|new|if|else|for|of|in|throw|try|catch|typeof)\b/],
    ["lit", /\b(?:true|false|null|undefined)\b/],
    ["num", /\b\d+(?:\.\d+)?\b/],
    ["fn", /\b[A-Za-z_$][\w$]*(?=\()/],
  ],
  bash: [
    ["com", /(?<=^|\s)#.*/],
    ["str", /"(?:\\.|[^"\\])*"|'[^']*'/],
    ["var", /\$\(?[A-Za-z_][\w]*\)?/],
    ["flag", /(?<=\s)--?[A-Za-z][\w-]*/],
    ["fn", /(?<=^\s*)(?:curl|pnpm|npm|npx|export|node)\b/],
  ],
  html: [
    ["com", /<!--[\s\S]*?-->/],
    ["kw", /<\/?[A-Za-z][\w-]*|\/?>/],
    ["key", /\b[\w-]+(?==)/],
    ["str", /"[^"]*"|'[^']*'/],
  ],
};
RULES.ts = RULES.js!;
RULES.javascript = RULES.js!;
RULES.sh = RULES.bash!;
RULES.shell = RULES.bash!;

const COLORS: Record<string, string> = {
  key: "text-[#d9c7ff]",
  str: "text-[#9fe3b8]",
  kw: "text-[#c4a7ff]",
  lit: "text-[#ffc98b]",
  num: "text-[#ffc98b]",
  com: "text-white/40 italic",
  fn: "text-[#8fc8ff]",
  var: "text-[#ffc98b]",
  flag: "text-[#8fc8ff]",
  dim: "text-white/45",
  method: "text-[#c4a7ff] font-semibold",
  header: "text-[#8fc8ff]",
};

function tokenize(code: string, rules: Rule[]): ReactNode[] {
  const combined = new RegExp(rules.map(([, rule]) => `(${rule.source})`).join("|"), "gm");
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of code.matchAll(combined)) {
    const index = match.index ?? 0;
    if (!match[0]) continue;
    if (index > last) out.push(code.slice(last, index));
    // Which rule matched: the first group that took part. Rules have no groups of their own.
    const ruleIndex = match.slice(1).findIndex((group) => group !== undefined);
    out.push(
      <span key={key++} className={COLORS[rules[ruleIndex]![0]]}>
        {match[0]}
      </span>,
    );
    last = index + match[0].length;
  }
  if (last < code.length) out.push(code.slice(last));
  return out;
}

function highlightHttp(code: string): ReactNode[] {
  const lines = code.split("\n");
  const out: ReactNode[] = [];
  let body = false;
  lines.forEach((line, index) => {
    if (index > 0) out.push("\n");
    const request = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)(\s+)(\S+)(.*)$/.exec(line);
    if (!body && request) {
      out.push(
        <span key={`m${index}`} className={COLORS.method}>
          {request[1]}
        </span>,
        request[2],
        <span key={`p${index}`} className="text-white">
          {request[3]}
        </span>,
        <span key={`r${index}`} className={COLORS.com}>
          {request[4]}
        </span>,
      );
      return;
    }
    const header = /^([\w-]+)(:\s)(.*)$/.exec(line);
    if (!body && header && !line.trimStart().startsWith("{")) {
      out.push(
        <span key={`h${index}`} className={COLORS.header}>
          {header[1]}
        </span>,
        header[2],
        header[3],
      );
      return;
    }
    if (line.trim()) body = true;
    out.push(<Fragment key={`b${index}`}>{tokenize(line, JSON_RULES)}</Fragment>);
  });
  return out;
}

function highlight(code: string, lang: string): ReactNode[] {
  if (lang === "http") return highlightHttp(code);
  const rules = RULES[lang];
  return rules ? tokenize(code, rules) : [code];
}

const LANGUAGE_NAMES: Record<string, string> = {
  http: "HTTP",
  json: "JSON",
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  bash: "Shell",
  sh: "Shell",
  shell: "Shell",
  html: "HTML",
  text: "Text",
  csv: "CSV",
};

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() =>
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        })
      }
      aria-label={copied ? "Copied" : "Copy code"}
      className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-white/60 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-white"
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      <span className="hidden sm:inline">{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function CodeFrame({ header, code, lang }: { header: ReactNode; code: string; lang: string }) {
  return (
    <div className="docs-code group/code my-6 overflow-hidden rounded-2xl bg-[#101217] text-[#e8eaee] shadow-[0_1px_0_rgb(255_255_255/0.04)_inset,0_18px_40px_-28px_rgb(11_13_18/0.6)] ring-1 ring-black/5">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-white/[0.07] pl-4 pr-2">
        {header}
        <CopyButton text={code} />
      </div>
      <pre className="quiet-scroll overflow-x-auto px-5 py-4 font-mono text-[13px] leading-[1.7] [scrollbar-color:rgb(255_255_255/0.15)_transparent]">
        <code>{highlight(code, lang)}</code>
      </pre>
    </div>
  );
}

export function CodeBlock({ code, lang, title }: { code: string; lang: string; title: string | null }) {
  return (
    <CodeFrame
      code={code}
      lang={lang}
      header={
        <span className="flex items-center gap-2.5 text-xs">
          <span className="flex gap-1.5" aria-hidden="true">
            <span className="size-2.5 rounded-full bg-white/10" />
            <span className="size-2.5 rounded-full bg-white/10" />
            <span className="size-2.5 rounded-full bg-white/10" />
          </span>
          <span className="font-medium text-white/80">{title ?? LANGUAGE_NAMES[lang] ?? lang}</span>
          {title && <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/35">{LANGUAGE_NAMES[lang] ?? lang}</span>}
        </span>
      }
    />
  );
}

function CodeGroup({ blocks }: { blocks: { lang: string; title: string; code: string }[] }) {
  const [active, setActive] = useState(0);
  const current = blocks[active] ?? blocks[0]!;
  return (
    <CodeFrame
      code={current.code}
      lang={current.lang}
      header={
        <div role="tablist" className="-mb-px flex self-stretch">
          {blocks.map((block, index) => (
            <button
              key={block.title}
              type="button"
              role="tab"
              aria-selected={index === active}
              onClick={() => setActive(index)}
              className={`relative px-3 text-xs font-medium transition-colors focus-visible:outline-white ${
                index === active ? "text-white after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary" : "text-white/50 hover:text-white/80"
              }`}
            >
              {block.title}
            </button>
          ))}
        </div>
      }
    />
  );
}

// ---- Blocks ----

const METHOD_COLORS: Record<string, string> = {
  GET: "bg-[#e4eefb] text-[#1f4e8c]",
  POST: "bg-[#e3f4e6] text-[#22613a]",
  PUT: "bg-[#fbefd2] text-[#7a5306]",
  PATCH: "bg-[#fbefd2] text-[#7a5306]",
  DELETE: "bg-[#fbe3ea] text-[#8e2548]",
};

export function MethodBadge({ method }: { method: string }) {
  return <span className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold tracking-wide ${METHOD_COLORS[method] ?? "bg-sunken text-ink"}`}>{method}</span>;
}

const CALLOUTS = {
  note: { icon: Info, box: "border-primary/40 bg-primary-soft/70", icon_: "text-primary-ink", label: "Note" },
  tip: { icon: Lightbulb, box: "border-[#bfe5cb] bg-verified-soft/70", icon_: "text-verified", label: "Tip" },
  warning: { icon: TriangleAlert, box: "border-note-line bg-note/70", icon_: "text-note-ink", label: "Worth knowing" },
} as const;

function headingClass(level: 2 | 3 | 4) {
  if (level === 2) return "mt-16 mb-4 scroll-mt-28 text-[1.6rem] font-semibold leading-tight tracking-[-0.03em] text-ink first:mt-0";
  if (level === 3) return "mt-10 mb-3 scroll-mt-28 text-[1.2rem] font-semibold tracking-[-0.02em] text-ink";
  return "mt-8 mb-2 scroll-mt-28 text-base font-semibold text-ink";
}

export function Blocks({ blocks, context }: { blocks: Block[]; context: LinkContext }) {
  return (
    <>
      {blocks.map((block, index) => (
        <BlockView key={index} block={block} context={context} />
      ))}
    </>
  );
}

function BlockView({ block, context }: { block: Block; context: LinkContext }) {
  switch (block.type) {
    case "heading": {
      const Tag = `h${block.level}` as "h2" | "h3" | "h4";
      return (
        <Tag id={block.id} className={`group/heading relative ${headingClass(block.level)}`}>
          <Inline text={block.text} context={context} />
          <a
            href={`#${block.id}`}
            aria-label="Link to this section"
            className="ml-2 inline-flex translate-y-[-1px] align-middle text-muted opacity-0 transition-opacity hover:text-primary-ink focus-visible:opacity-100 group-hover/heading:opacity-100"
          >
            <Link2 size={16} aria-hidden="true" />
          </a>
        </Tag>
      );
    }
    case "paragraph":
      return (
        <p className="my-4 text-[15.5px] leading-[1.75] text-ink/80">
          <Inline text={block.text} context={context} />
        </p>
      );
    case "list": {
      const Tag = block.ordered ? "ol" : "ul";
      return (
        <Tag start={block.ordered ? block.start : undefined} className={`my-4 space-y-2.5 text-[15.5px] leading-[1.7] text-ink/80 ${block.ordered ? "docs-steps" : ""}`}>
          {block.items.map((item, index) => (
            <li key={index} className={`relative ${block.ordered ? "pl-9" : "pl-5"}`}>
              {block.ordered ? (
                <span aria-hidden="true" className="absolute left-0 top-[0.2em] grid size-6 place-items-center rounded-full bg-sunken font-mono text-[11px] font-semibold text-ink">
                  {block.start + index}
                </span>
              ) : (
                <span aria-hidden="true" className="absolute left-0.5 top-[0.72em] size-[5px] rounded-full bg-primary-ink/70" />
              )}
              {item.map((child, childIndex) =>
                child.type === "paragraph" && childIndex === 0 ? (
                  <Inline key={childIndex} text={child.text} context={context} />
                ) : (
                  <div key={childIndex} className="[&>*:first-child]:mt-2 [&>*:last-child]:mb-0">
                    <BlockView block={child} context={context} />
                  </div>
                ),
              )}
            </li>
          ))}
        </Tag>
      );
    }
    case "code":
      return <CodeBlock code={block.code} lang={block.lang} title={block.title} />;
    case "codegroup":
      return <CodeGroup blocks={block.blocks} />;
    case "table": {
      const shortFirst = block.rows.every((row) => (row[0] ?? "").length <= 44);
      return (
        <div className="quiet-scroll my-6 overflow-x-auto rounded-2xl border border-line">
          <table className="w-full border-collapse text-left text-[14px] leading-relaxed">
            {block.head.some((cell) => cell.trim()) && (
              <thead className="bg-canvas">
                <tr>
                  {block.head.map((cell, index) => (
                    <th key={index} className="whitespace-nowrap border-b border-line px-4 py-2.5 text-xs font-semibold text-muted">
                      <Inline text={cell} context={context} />
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex} className="border-t border-line align-top first:border-t-0">
                  {row.map((cell, index) => (
                    <td key={index} className={`px-4 py-3 ${index === 0 ? `font-medium text-ink ${shortFirst ? "whitespace-nowrap" : "min-w-[12rem]"}` : "min-w-[10rem] text-ink/75"}`}>
                      <Inline text={cell} context={context} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "callout": {
      const style = CALLOUTS[block.kind];
      const Icon = style.icon;
      return (
        <aside className={`my-6 flex gap-3.5 rounded-2xl border px-5 py-4 ${style.box}`}>
          <Icon size={18} className={`mt-[3px] shrink-0 ${style.icon_}`} aria-hidden="true" />
          <div className="min-w-0 flex-1 text-[15px] [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:my-2 [&_p]:text-ink/85">
            <span className="sr-only">{style.label}: </span>
            <Blocks blocks={block.blocks} context={context} />
          </div>
        </aside>
      );
    }
    case "cards":
      return (
        <div className="my-8 grid gap-3 sm:grid-cols-2">
          {block.items.map((card) => (
            <DocLink
              key={card.href}
              href={card.href}
              context={context}
              className="group/card relative flex flex-col rounded-2xl border border-line bg-surface p-5 no-underline shadow-card transition-[border-color,box-shadow,transform] duration-200 hover:-translate-y-0.5 hover:border-primary hover:shadow-lift"
            >
              <span className="flex items-center justify-between gap-3 text-[15px] font-semibold tracking-tight text-ink">
                {card.title}
                <ArrowUpRight size={16} className="text-muted transition-[color,transform] group-hover/card:translate-x-0.5 group-hover/card:-translate-y-0.5 group-hover/card:text-primary-ink" aria-hidden="true" />
              </span>
              {card.text && <span className="mt-1.5 text-sm leading-relaxed text-muted">{card.text}</span>}
            </DocLink>
          ))}
        </div>
      );
    case "endpoint":
      return (
        <div className="my-5 flex flex-wrap items-center gap-2.5 rounded-xl border border-line bg-canvas px-4 py-3">
          <MethodBadge method={block.method} />
          <code className="font-mono text-[13.5px] text-ink [overflow-wrap:anywhere]">{block.path}</code>
        </div>
      );
    case "rule":
      return <hr className="my-12 border-line" />;
  }
}
