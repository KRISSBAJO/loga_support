import { activityDestination, type Route } from "./liveData";

type Item = Parameters<typeof activityDestination>[0] & { id: string };
type Page = { items: Item[]; next?: string | null };

export async function resolvePushTap(tag: unknown, readPage: (cursor?: string) => Promise<Page>) {
  const match = typeof tag === "string" && /^activity-([0-9]{1,18})$/.exec(tag);
  const fallback: Route = {screen:"Activity"};
  if (!match) return {route:fallback};
  const id = match[1]!;
  let cursor: string | undefined;
  const visited = new Set<string>();
  do {
    const page = await readPage(cursor);
    const item = page.items.find(row => row.id === id);
    if (item) return {route:activityDestination(item) ?? fallback, activityId:id};
    cursor = page.next ?? undefined;
    if (!cursor || visited.has(cursor)) break;
    visited.add(cursor);
  } while (cursor);
  return {route:fallback};
}
