import type {agentClient,InboxCounts,RecordDetail} from "./liveData";
import {ApiError,type Profile} from "./agentApi";
import type {Reminder} from "./ThreadTools";

type Client=ReturnType<typeof agentClient>;
type ShiftRow={id:string;subject?:string;title?:string;reference?:string;lead?:string;due?:string;event_id?:string};
type Records={rows:ShiftRow[];total:number;next_cursor?:string|null};
type Report={range:{from:string;to:string;timezone:string}; open_now:{unassigned:number;overdue:number};
  totals:{first_reply_median_minutes:number|null;first_replies:number;first_replies_on_time:number;response_missed:number}};
export type ShiftRoute={screen:"Shift overview"|"Shift handoff"} | {screen:"Shift records";list:"overdue"|"soon"|"incidents"|"missed";team?:string;name?:string;from?:string;to?:string;cursor?:string};
type Alert=RecordDetail & {escalated_at?:string};
type Schedule={id:string;name:string;on_call:{name:string}|null;until:string|null};
export type ShiftPage =
  | {kind:"overview";report:Report;queues:InboxCounts["teams"];incidents:number;target?:number}
  | {kind:"handoff";alerts:Alert[];alertLimit:boolean;incidents:Records;coverage:Schedule[];reminders:Reminder[];due:Records}
  | {kind:"shiftRecords";records:Records};

function filtered(client:Client,record:string,filters:object,sort:string) {
  return client.post("views/preview",{record,filters,sort}) as Promise<Records>;
}
export async function canLeadShift(client:Client,profile?:Profile){
  if(!profile?.permissions.includes("reports.view"))return false;
  if(profile.role==="admin")return true;
  const directory=await client.read<{teams:{lead_id:string|null;desk:string}[]}>("directory");
  return directory.teams.some(t=>t.lead_id===profile.membership_id && t.desk===profile.desk);
}
export async function loadShift(client:Client,route:ShiftRoute,profile?:Profile):Promise<ShiftPage> {
  if(!profile||!await canLeadShift(client,profile)) throw new ApiError(403,"This view requires a queue lead or administrator with report access.");
  const incidents=()=>filtered(client,"incidents",{status:"open"},"updated");
  const deadlines=(due:string,team?:string)=>filtered(client,"requests",{status:"open",waiting_on:"team",due,...(team?{team_id:team}:{})},"due");
  if(route.screen==="Shift overview"){
    const [report,counts,active,target]=await Promise.all([
      client.read<Report>("reports?days=7"),client.read<InboxCounts>("inbox-counts"),incidents(),
      profile.permissions.includes("settings.manage")?client.serviceTargets():undefined]);
    return {kind:"overview",report,queues:[...counts.teams].sort((a,b)=>b.open_count-a.open_count||a.name.localeCompare(b.name)),incidents:active.total,target:target?.response_target_minutes};
  }
  if(route.screen==="Shift handoff"){
    const [alerts,active,schedules,reminders,due]=await Promise.all([
      client.read<{alerts:Alert[]}>("alerts?state=open"),incidents(),client.read<{schedules:Schedule[]}>("oncall"),
      client.read<{reminders:Reminder[]}>("reminders"),deadlines("soon")]);
    return {kind:"handoff",alerts:alerts.alerts.filter(a=>a.escalated_at),alertLimit:alerts.alerts.length===100,
      incidents:active,coverage:schedules.schedules,reminders:reminders.reminders,due};
  }
  if(route.screen!=="Shift records") throw new Error("Unknown shift screen.");
  if(route.list==="missed"){
    const params=new URLSearchParams({metric:"response_missed",from:route.from!,to:route.to!});
    if(route.cursor)params.set("before",route.cursor);
    const page=await client.read<{requests:ShiftRow[];next_cursor:string|null}>("reports/requests?"+params);
    return {kind:"shiftRecords",records:{rows:page.requests,total:page.requests.length,next_cursor:page.next_cursor}};
  }
  if(route.list==="incidents") return {kind:"shiftRecords",records:await incidents()};
  const result=await deadlines(route.list,route.team);
  if(result.total<=result.rows.length)return {kind:"shiftRecords",records:result};
  // Preview is capped at 200. The inbox cursor covers the rest of a large desk.
  const params=new URLSearchParams({view:route.team?"team":"all"});
  if(route.team)params.set("team_id",route.team);
  const cutoff=Date.now()+(route.list==="soon"?3600000:0);
  const matches=new Map<string,ShiftRow>();
  const seen=new Set<string>();
  for(;;){
    const page=await client.read<{tickets:{id:string;subject:string;reference:string;status:string;waiting_on:string;next_response_due_at:string|null}[];next_cursor?:string}>("tickets?"+params);
    for(const t of page.tickets)if(t.status==="open"&&t.waiting_on==="team"&&t.next_response_due_at&&Date.parse(t.next_response_due_at)<cutoff)
      matches.set(t.id,{id:t.id,subject:t.subject,reference:t.reference,due:t.next_response_due_at});
    if(!page.next_cursor)break;
    if(seen.has(page.next_cursor))throw new Error("Queue pagination stalled. Refresh to try again.");
    seen.add(page.next_cursor);params.set("cursor",page.next_cursor);
  }
  return {kind:"shiftRecords",records:{rows:[...matches.values()].sort((a,b)=>Date.parse(a.due!)-Date.parse(b.due!)),total:matches.size}};
}
