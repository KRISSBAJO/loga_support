import { request } from "./agentApi";

export type Tab = "Home" | "Inbox" | "Channels" | "Activity" | "Account";
export type Route =
    | { screen: Tab; cursor?: string; query?: string }
  | { screen: "Ticket"; id: string; desk: string; focus?: string }
  | { screen: "Channel"; id: string; name: string }
  | { screen: "Thread"; id: string; channel: string };

type Ticket = { id: string; reference: string; subject: string; customer_name: string; team_name: string | null; waiting_on: string; status: string };
type Message = { id: string; author_name: string; visibility: "public" | "internal"; body: string | null; redacted: boolean; reply_to_id: string | null };
type Channel = { id: string; name: string; topic: string | null; unread: number; archived_at: string | null };
type Post = { id: string; channel_id: string; body: string | null; author_name: string; deleted: boolean; reply_count: number; record: { visible: boolean; type: string; subject?: string; reference?: string; desk?: string; id: string } | null };
type Where = { type: "ticket"; ticket_id: string; desk: string; subject: string; message_id: string | null } | { type: "channel"; channel_name: string; thread_id: string };
type Activity = { id: string; kind: string; accessible: boolean; events: number; actors: string[]; read: boolean; excerpt: string | null; where: Where | null };
type Data =
  | { kind: "queue"; tickets: Ticket[]; unread: number; next_cursor?: string | null }
  | { kind: "ticket"; ticket: Ticket & { messages: Message[] } }
  | { kind: "channels"; channels: Channel[] }
  | { kind: "posts"; posts: Post[]; archived: boolean }
  | { kind: "activity"; items: Activity[] };

export const plain = (body: string) => body.replace(/@\[([^\]\n]{1,80})\]\((member|team):[0-9a-f-]{36}\)/gi, "@$1");

export function agentClient(origin: string, desk: string, signal: AbortSignal) {
  const headers = { "x-desk": desk, "Content-Type": "application/json" };
  return {
    async read<T>(path: string): Promise<T> {
      const value = await request<T>(origin, "agent/" + path, signal, { headers });
      if (value === undefined) throw new Error("Missing workspace response.");
      return value;
    },
    post(path: string, data: object, sendKey?: string) {
      return request(origin, "agent/" + path, signal, { method: "POST", headers: sendKey ? { ...headers, "Idempotency-Key": sendKey } : headers, body: JSON.stringify(data) });
    },
  };
}

export async function loadPage(client: ReturnType<typeof agentClient>, route: Route): Promise<Data> {
  const read = client.read;
  switch (route.screen) {
    case "Home":
    case "Inbox": {
      const path = "tickets?view=mine" + (route.cursor ? "&cursor=" + encodeURIComponent(route.cursor) : "");
      const [queue, count] = await Promise.all([read<{ tickets: Ticket[]; next_cursor?: string | null }>(path), read<{ unread: number }>("activity/unread")]);
      return { kind: "queue", ...queue, unread: count.unread };
    }
    case "Ticket": return { kind: "ticket", ticket: await read<Ticket & { messages: Message[] }>("tickets/" + route.id) };
    case "Channels": return { kind: "channels", ...(await read<{ channels: Channel[] }>("channels")) };
    case "Channel": {
      const [page, channel] = await Promise.all([read<{ posts: Post[] }>("channels/" + route.id + "/posts?limit=100"), read<Channel>("channels/" + route.id)]);
      return { kind: "posts", posts: page.posts, archived: !!channel.archived_at };
    }
    case "Thread": {
      const thread = await read<{ post: Post & {channel_id:string}; replies: Post[] }>("posts/" + route.id);
      const channel = await read<Channel>("channels/" + thread.post.channel_id);
      return { kind: "posts", posts: [thread.post, ...thread.replies], archived: !!channel.archived_at };
    }
    case "Activity": return { kind: "activity", ...(await read<{ items: Activity[] }>("activity?limit=100")) };
    default: throw new Error("Unknown workspace screen.");
  }
}

export type PageData = Awaited<ReturnType<typeof loadPage>>;
