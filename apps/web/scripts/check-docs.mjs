// Keeps the docs at /docs in step with what they describe.
//
//   pnpm --filter @logaxp/web docs:check
//
// It fails when:
//   - a page names a README.md section (front matter `readme:`) that no longer exists;
//   - a README.md section that describes the product is covered by no page
//     (sections about running the code are listed in NOT_FOR_USERS);
//   - a page mentions an endpoint (`POST /v1/...`) the API does not have;
//   - a page links to a docs page that does not exist.
// The agent API reference needs no check: it is docs/api/agent-api.md itself.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const contentDir = join(here, "..", "src", "docs", "content");

// README sections about building, running and testing the code, not about using the product.
const NOT_FOR_USERS = new Set([
  "Layout",
  "Run it locally",
  "Register a new company",
  "Public demo",
  "Backups and recovery",
  "Load and what a request costs",
  "Checks",
  "Rules the code depends on",
]);

const problems = [];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".md") ? [path] : [];
  });
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}

// ---- Pages that exist ----

const pages = walk(contentDir).map((file) => {
  const raw = readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(raw);
  const data = Object.fromEntries((front?.[1] ?? "").split("\n").map((line) => /^(\w+):\s*(.*)$/.exec(line)).filter(Boolean).map((m) => [m[1], m[2].trim()]));
  const path = relative(contentDir, file).replace(/\\/g, "/").replace(/\.md$/, "").replace(/(^|\/)index$/, "");
  return { file: relative(root, file).replace(/\\/g, "/"), path, data, body: front ? raw.slice(front[0].length) : raw };
});

const agentApi = readFileSync(join(root, "docs", "api", "agent-api.md"), "utf8").replace(/\r\n?/g, "\n");
const agentPages = [...agentApi.matchAll(/^## (\d+)\.\s+(.*)$/gm)].map((m) => `reference/agent-api/${slugify(m[2].split(":")[0])}`);
const known = new Set([...pages.map((page) => page.path), "reference/agent-api", ...agentPages]);

// ---- README sections ----

const readme = readFileSync(join(root, "README.md"), "utf8");
const sections = [...readme.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
const covered = new Set();
for (const page of pages) {
  for (const name of (page.data.readme ?? "").split("|").map((part) => part.trim()).filter(Boolean)) {
    if (!sections.includes(name)) problems.push(`${page.file}: names README section "${name}", which README.md no longer has. Check the page still says what the README does.`);
    covered.add(name);
  }
}
for (const section of sections) {
  if (!covered.has(section) && !NOT_FOR_USERS.has(section)) {
    problems.push(`README.md: "${section}" is in no docs page. Write it up under apps/web/src/docs/content and name it in that page's readme: line, or add it to NOT_FOR_USERS in this script.`);
  }
}

// ---- Endpoints ----

const routeFiles = readdirSync(join(root, "apps", "api", "src", "routes")).filter((name) => name.endsWith(".ts"));
const routes = [];
for (const name of routeFiles) {
  const source = readFileSync(join(root, "apps", "api", "src", "routes", name), "utf8");
  for (const m of source.matchAll(/\.(get|post|put|patch|delete)(?:<[^>]*>)?\(\s*"(\/v1\/[^"]+)"/g)) routes.push({ method: m[1].toUpperCase(), path: m[2] });
  // SCIM's routes are written relative to their prefix.
  const prefix = /prefix:\s*"(\/v1\/[^"]+)"/.exec(source)?.[1];
  if (prefix) for (const m of source.matchAll(/\b\w+\.(get|post|put|patch|delete)\(\s*"(\/[A-Za-z][^"]*)"/g)) routes.push({ method: m[1].toUpperCase(), path: prefix + m[2] });
}

const pattern = (path) => new RegExp(`^${path.split("/").map((part) => (part.startsWith(":") ? "[^/]+" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/")}$`);
const routePatterns = routes.map((route) => ({ ...route, test: pattern(route.path) }));

for (const page of pages) {
  const mentioned = [
    ...page.body.matchAll(/\b(GET|POST|PUT|PATCH|DELETE)\s+(\/v1\/[^\s`?"'<)]+)/g),
    ...page.body.matchAll(/^:::endpoint\s+(GET|POST|PUT|PATCH|DELETE)\s+(\/v1\/\S+)/gm),
  ];
  // Relative SCIM calls are written as "POST /Users" on the SCIM page.
  if (page.path === "build/scim") mentioned.push(...[...page.body.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/Users[^`?\s]*)/g)].map((m) => [m[0], m[1], `/v1/scim/v2${m[2]}`]));
  for (const m of mentioned) {
    const method = m[1];
    const path = m[2].replace(/[.,;:]+$/, "").replace(/\{\{[^}]+\}\}/g, "x");
    const found = routePatterns.some((route) => route.method === method && (route.path === path || route.test.test(path)));
    if (!found) problems.push(`${page.file}: mentions ${method} ${path}, which no route in apps/api/src/routes answers.`);
  }
}

// ---- Links between pages ----

for (const page of pages) {
  for (const m of page.body.matchAll(/\]\((\/docs[^)#\s]*)(#[^)\s]*)?\)/g)) {
    const target = m[1].replace(/^\/docs\/?/, "").replace(/\/$/, "");
    if (!known.has(target)) problems.push(`${page.file}: links to /docs/${target}, which is not a page.`);
  }
}

if (problems.length) {
  console.error(`The docs are out of step in ${problems.length} place${problems.length === 1 ? "" : "s"}:\n`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`Docs in step: ${pages.length} written pages, ${agentPages.length + 1} from the agent API, ${covered.size} README sections, ${routes.length} routes checked.`);
