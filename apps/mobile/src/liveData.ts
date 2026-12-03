import {customerProfile,type Customer,type ReplyBy,type Calls} from "./customerChannels";
import {loadInsights,type Insights,type Reports} from "./requestInsights";
import type {Reminder} from "./ThreadTools";
import {loadShift,type ShiftRoute,type ShiftPage} from "./shiftData";
import { ApiError, request, type Profile } from "./agentApi";
import type { HomeSummary } from "./HomeScreen";

export type Tab = "Home" | "Inbox" | "Channels" | "Activity" | "Account";
export type ActivityFilter = "all" | "unread" | "mentions" | "assigned";
export type InboxView = "mine" | "all" | "unassigned" | "waiting_on_customer" | "team";
export type TeamQueue = {id:string; name:string; color?:string; open_count:number};
export type InboxCounts = {all_open:number; mine:number; unassigned:number; waiting_on_customer:number; teams:TeamQueue[]};
type SavedView = {id:string; name:string; record:"requests"|"alerts"|"incidents"; shared:boolean; mine:boolean};
type ViewRow = {id:string; subject?:string; title?:string; reference?:string; desk?:string; status?:string};
export type Route =
  | {screen:"Customer";id:string;desk:string;fromTicket?:string}
  | {screen:"Reports"}
  | ShiftRoute
    | { screen: Tab; view?: InboxView; teamId?: string; cursor?: string; query?: string; filter?: ActivityFilter; archived?: boolean; direct?:boolean }
  | { screen: "Customer history"; contactId: string; desk: string; cursor?: string }
  | { screen:"Organization"; id:string }
  | { screen:"Saved views" } | { screen:"Saved view"; id:string }
  | { screen:"Reminders" }
  | {screen:"Alerts"; state?:AlertState} | {screen:"Incidents"}
  | { screen: "Alert" | "Incident"; id:string; desk?:string; activityId?:string }
  | {screen:"Article"; id:string}
  | { screen: "Search"; type?:string; query: string; cursor?: string }
  | { screen: "Ticket"; id: string; desk: string; focus?: string }
  | { screen: "Channel"; id: string; name: string; cursor?: string }
  | { screen: "Thread"; id: string; channel: string; focus?: string };

type Ticket = { id: string; reference: string; subject: string; customer_name: string; team_name: string | null; team_color?: string | null; team_id?: string | null; priority?:string; next_response_due_at?:string|null; waiting_on: string; status: string };
export type FileInfo = {id:string; filename:string; scan_status:"pending"|"clean"|"quarantined"};
export type Article = {id:string;title:string;body:string;status:string};
export type SearchHit = {id:string;type:string;title:string;context:string;snippet:string|null;open:
  | {kind:"request";ticket_id:string;desk:string;message_id?:string}
  | {kind:"thread";channel_id:string;thread_id:string;post_id:string}
  | {kind:"alert";alert_id:string} | {kind:"incident";incident_id:string} | {kind:"article";article_id:string}};
export function hitRoute(hit:SearchHit):Route {
  const o=hit.open;
  switch(o.kind) {
    case "request": return {screen:"Ticket",id:o.ticket_id,desk:o.desk,focus:o.message_id};
    case "thread": return {screen:"Thread",id:o.thread_id,channel:o.channel_id,focus:o.post_id};
    case "alert": return {screen:"Alert",id:o.alert_id};
    case "incident": return {screen:"Incident",id:o.incident_id};
    case "article": return {screen:"Article",id:o.article_id};
  }
}
export type TicketDetail = Omit<Ticket,"customer_name"> & {customer_name:string|null} & { organization?:{id:string;name:string;notes:string|null;other_open:number}|null;
  verified_context?:{source:string;captured_at:string;fields:{key:string;label:string;value:string|number|boolean}[]}|null;
  employee?:{service:{name:string};answers:{label:string;value:string|boolean}[];approval:{status:string;approver:string|null}|null;tasks:{id:string;title:string;done_at:string|null}[]}|null;
  application_name?:string; contact_id: string; customer_email: string | null; customer_email_notifications: boolean; customer_email_undeliverable: boolean; assignee_id: string | null; assignee_name: string | null; resolution_reason: string | null; messages: Message[] };
type Message = {channel?:string; author_type?:string; attachments?:FileInfo[]; delivery?:{status:string}|null; id: string; author_name: string|null; visibility: "public" | "internal"; body: string | null; redacted: boolean; reply_to_id: string | null };
export type Member = {id:string; display_name:string; role:string};
export type Channel = {kind?:"channel"|"direct"; label?:string;visibility:"workspace"|"private"; my_notify:"all"|"mentions"|"none"|null; my_role:"owner"|"member"|null; member_count:number; members?:Member[]; id: string; name: string; topic: string | null; unread: number; archived_at: string | null };
export type Post = {reactions?:{emoji:string;count:number;mine:boolean;people:string[]}[];parent_id?:string|null;author_id:string|null; pinned_at:string|null; following:boolean; created_at:string; edited_at:string|null; id: string; channel_id: string; body: string | null; author_name: string; deleted: boolean; reply_count: number; record: { visible: boolean; type: string; subject?: string; reference?: string; desk?: string; id: string } | null };
type Where = {type:"alert"; alert_id:string; title:string} | {type:"incident"; incident_id:string; title:string; desk:string} | { type: "ticket"; ticket_id: string; desk: string; subject: string; message_id: string | null } | { type: "channel"; direct?:boolean; channel_name: string; thread_id: string; post_id?: string | null };
export type Activity = {note?:string|null; updated_at:string; id: string; kind: string; accessible: boolean; events: number; actors: string[]; read: boolean; excerpt: string | null; where: Where | null };
export function activityDestination(item: Pick<Activity, "accessible" | "where"> & {id?:string}): Route | undefined {
  if (!item.accessible || !item.where) return;
  const target = item.where;
  if (target.type === "alert") return {screen:"Alert",id:target.alert_id,activityId:item.id};
  if (target.type === "incident") return {screen:"Incident",id:target.incident_id,desk:target.desk,activityId:item.id};
  if (target.type === "ticket") {
    return { screen: "Ticket", id: target.ticket_id, desk: target.desk, focus: target.message_id ?? undefined };
  }
  return { screen: "Thread", id: target.thread_id, channel: target.channel_name, focus: target.post_id ?? undefined };
}

export const alertStates = {open:"Open",unacknowledged:"Unacknowledged",mine:"Mine",resolved:"Resolved",suppressed:"Suppressed",all:"All"} as const;
export type AlertState = keyof typeof alertStates;
export type RecordDetail = {
  id:string; title:string; status:string; summary?:string; severity?:string; service?:string; fired_at?:string;
  acknowledged_at?:string; suppressed?:boolean; incident_id?:string; lead_name?:string; lead_id?:string; owner_name?:string;
  post_id?:string; channel_name?:string; channel?:{id:string;name:string}; open_requests?:number;
  history?:{id:string;kind:string;occurred_at:string;actor:string|null}[];
  linked?:{id:string;reference:string;subject:string}[]; linked_alerts?:{id:string;title:string}[];
  updates?:{id:string;body:string;author:string|null;audience:string;kind:string;created_at:string}[];
};
type Data =
  | ShiftPage
  | {kind:"home"; summary:HomeSummary}
  | {kind:"reminders";items:Reminder[]}
  | {kind:"responseList";rows:RecordDetail[]}
  | {kind:"record"; detail:RecordDetail}
  | { kind: "search"; tickets: Ticket[]; next_cursor?: string | null }
  | {kind:"article";article:Article}
  | {kind:"workspaceSearch";results:SearchHit[];counts:Record<string,number>}
  | {kind:"organization"; organization:{name:string;notes:string|null;open_requests:number;recent:{id:string;subject:string;reference:string;status:string}[]}}
  | {kind:"views"; views:SavedView[]}
  | {kind:"view"; view:SavedView; rows:ViewRow[]; total:number}
  | { kind: "queue"; counts:InboxCounts; tickets: Ticket[]; next_cursor?: string | null }
  | {kind:"customer";customer:Customer}
  | {kind:"reports"; report:Reports}
  | { kind: "ticket"; ticket: TicketDetail; insights:Insights; replyBy?:ReplyBy|null; calls?:Calls|null }
  | { kind: "channels"; channels: Channel[] }
  | { kind: "posts"; posts: Post[]; channel:Channel; pinned:Post[]; next?:string|null; archived: boolean }
  | { kind: "activity"; items: Activity[]; next?:string|null };

export const plain = (body: string) => body.replace(/@\[([^\]\n]{1,80})\]\((member|team):[0-9a-f-]{36}\)/gi, "@$1");

export function agentClient(origin: string, desk: string, signal: AbortSignal) {
  const headers = { "x-desk": desk, "Content-Type": "application/json" };
  return {
    serviceTargets:()=>request<{response_target_minutes:number}>(origin,"admin/sla",signal,{headers}),
    async read<T>(path: string): Promise<T> {
      const value = await request<T>(origin, "agent/" + path, signal, { headers });
      if (value === undefined) throw new Error("Missing workspace response.");
      return value;
    },
    mutate(method:"PUT"|"PATCH"|"DELETE",path:string,data?:object) {
      return request(origin,"agent/"+path,signal,{method,headers,body:data===undefined?undefined:JSON.stringify(data)});
    },
    post(path: string, data: object, sendKey?: string) {
      return request(origin, "agent/" + path, signal, { method: "POST", headers: sendKey ? { ...headers, "Idempotency-Key": sendKey } : headers, body: JSON.stringify(data) });
    },
  };
}

export async function loadPage(client: ReturnType<typeof agentClient>, route: Route, profile?:Profile): Promise<Data> {
  const read = client.read;
  switch (route.screen) {
    case "Shift overview": case "Shift handoff": case "Shift records": return loadShift(client,route,profile);
    case "Customer history": {
      const query = route.cursor ? "?cursor=" + encodeURIComponent(route.cursor) : "";
      return { kind: "search", ...(await read<{ tickets: Ticket[]; next_cursor: string | null }>("contacts/" + route.contactId + "/tickets" + query)) };
    }
    case "Article": return {kind:"article",article:await read<Article>("articles/"+route.id)};
    case "Search": {
      const params = new URLSearchParams({ q: route.query });
      if (route.type) params.set("type",route.type);
      return {kind:"workspaceSearch", ...(await read<{results:SearchHit[];counts:Record<string,number>}>("workspace-search?" + params))};
    }
    // One call says what the home screen shows: counts, what is next, alerts, on call, Activity, channels.
    case "Home": {
      try {
        const summary=await read<HomeSummary>("home");
        if(summary.channels.some(c=>!c.label && c.name.startsWith("dm-"))) {
          const {channels}=await read<{channels:Channel[]}>("channels");
          const labels=new Map(channels.map(c=>[c.id,c.label]));
          summary.channels=summary.channels.map(c=>({...c,label:c.label??labels.get(c.id)}));
        }
        return {kind:"home",summary};
      }
      catch(error) {
        if (!(error instanceof ApiError) || error.status !== 404 || !profile) throw error;
      }
      type Queue = {tickets:(Ticket & {next_response_due_at:string|null})[]; next_cursor?:string|null};
      const [mine, unassigned, activity, badge, channels] = await Promise.all([
        read<Queue>("tickets?view=mine"),read<Queue>("tickets?view=unassigned"),
        read<{items:Activity[]}>("activity?filter=unread&limit=4"),read<{unread:number}>("activity/unread"),
        read<{channels:Channel[]}>("channels")
      ]);
      const now=Date.now();
      function ticket(t:Queue["tickets"][number]):HomeSummary["next"][number] {
        const time=t.next_response_due_at ? Date.parse(t.next_response_due_at) : NaN;
        return {...t,desk:profile!.desk,due:!Number.isFinite(time)?null:time<=now?"overdue":time<=now+3600000?"soon":"later"};
      }
      const waiting=mine.tickets.filter(t=>t.waiting_on==="team").map(ticket);
      return {kind:"home",summary:{
        partial:{mineMore:!!mine.next_cursor,unassignedMore:!!unassigned.next_cursor},
        me:{membership_id:profile.membership_id,display_name:profile.display_name,first_name:profile.display_name.trim().split(/\s+/)[0]??""},
        workspace:{name:profile.workspace.name,timezone:""}, counts:{mine:mine.tickets.length,waiting:waiting.length,
        due_soon:waiting.filter(t=>t.due==="soon"||t.due==="overdue").length,unassigned:unassigned.tickets.length,unread:badge.unread,alerts:0},
        next:waiting.slice(0,4),unassigned:unassigned.tickets.slice(0,4).map(ticket),
        activity:activity.items,channels:channels.channels.filter(c=>c.my_role&&!c.archived_at&&c.unread>0).slice(0,5),
        alerts:[],on_call:{me:[],others:[]},quiet:{dnd_now:false,dnd_until:null,quiet_now:false,quiet_to:null}
      }};
    }
    case "Inbox": {
      const params = new URLSearchParams({view:route.view ?? "mine"});
      if (route.view === "team") {
        if (!route.teamId) throw new Error("Choose a team queue.");
        params.set("team_id",route.teamId);
      }
      if (route.cursor) params.set("cursor",route.cursor);
      const [page, counts] = await Promise.all([
        read<{tickets:Ticket[]; next_cursor?:string|null}>("tickets?" + params),
        read<InboxCounts>("inbox-counts"),
      ]);
      return {kind:"queue", ...page, counts};
    }
    case "Organization": return {kind:"organization",organization:await read<Extract<Data,{kind:"organization"}>["organization"]>("organizations/"+route.id)};
    case "Saved views": return {kind:"views", ...(await read<{views:SavedView[]}>("views"))};
    case "Saved view": return {kind:"view", ...(await read<{view:SavedView; rows:ViewRow[]; total:number}>("views/"+route.id+"/results"))};
    case "Customer":return {kind:"customer",customer:await customerProfile(read,route.id)};
    case "Reports":
      if(!profile?.permissions.includes("reports.view"))throw new ApiError(403,"Report access is required.");
      return {kind:"reports",report:await read<Reports>("reports")};
    case "Ticket": {
      const ticket=await read<TicketDetail>("tickets/"+route.id);
      const base="tickets/"+route.id+"/";
      async function optional<T>(path:string){
        if(route.screen!=="Ticket" || route.desk!=="customer")return;
        try{return await read<T>(base+path);}
        catch(e){if(e instanceof ApiError && e.status===401)throw e;return null;}
      }
      const [insights,replyBy,calls]=await Promise.all([loadInsights(read,ticket),optional<ReplyBy>("reply-by"),optional<Calls>("calls")]);
      return {kind:"ticket",ticket,insights,replyBy,calls};
    }
    case "Alerts": return {kind:"responseList",rows:(await read<{alerts:RecordDetail[]}>("alerts?state="+(route.state??"open"))).alerts};
    case "Incidents": return {kind:"responseList",rows:(await read<{incidents:RecordDetail[]}>("incidents")).incidents};
    case "Alert": case "Incident": return {kind:"record",detail:await read<RecordDetail>((route.screen==="Alert"?"alerts/":"incidents/")+route.id)};
    case "Channels": return { kind: "channels", ...(await read<{ channels: Channel[] }>("channels"+(route.archived?"?archived=true":""))) };
    case "Channel": {
      const [page, channel] = await Promise.all([read<{ posts: Post[]; pinned:Post[]; next:string|null }>("channels/" + route.id + "/posts?limit=40"+(route.cursor?"&before="+encodeURIComponent(route.cursor):"")), read<Channel>("channels/" + route.id)]);
      return { kind: "posts", ...page, channel, archived: !!channel.archived_at };
    }
    case "Thread": {
      const thread = await read<{ post: Post & {channel_id:string}; replies: Post[] }>("posts/" + route.id);
      const channel = await read<Channel>("channels/" + thread.post.channel_id);
      return { kind: "posts", posts: [thread.post, ...thread.replies], channel, pinned:[], archived: !!channel.archived_at };
    }
    case "Reminders": return {kind:"reminders",items:(await read<{reminders:Reminder[]}>("reminders")).reminders};
    case "Activity": return { kind: "activity", ...(await read<{ items: Activity[]; next:string|null }>("activity?limit=40&filter="+(route.filter??"all")+(route.cursor?"&before="+encodeURIComponent(route.cursor):""))) };
    default: throw new Error("Unknown workspace screen.");
  }
}

export type PageData = Awaited<ReturnType<typeof loadPage>>;
