import {inboundLabel} from "./customerChannels";
import {ApiError} from "./agentApi";
import type {TicketDetail} from "./liveData";

type Named = {id:string; name:string};
export type Rating = {score:number|null; label:string|null; comment:string|null; agent:Named|null; queue:Named|null};
export const turnLabels = {pending:"About to answer", working:"Answering", answered:"Answered", resolved:"Closed it as solved", handed_over:"Handed to the team", failed:"Could not answer"};
type AgentHistory = {handed_over_at:string|null; turns:{status:keyof typeof turnLabels; reason:string|null; sources:{title:string;url:string}[]; finished_at:string|null; reply_message_id:string|null}[]};
type Receipt = {message_id:string; kind:"text"|"template"; status:"sent"|"delivered"|"read"|"failed"; error:string|null; updated_at:string};
export type WhatsApp = {whatsapp:false} | {whatsapp:true; phone:string; connected:boolean; window_open:boolean; window_ends_at:string|null; template_set:boolean; replies:Receipt[]};
export type Reports = {satisfaction?:{score:number|null;previous_score:number|null;response_rate:number|null;average:number|null;recent:{ticket_id:string;reference:string;subject:string;score:number;label:string;comment:string|null;agent:string|null;rated_at:string}[]};
  ai_agent?:{requests:number;resolution_rate:number|null;handed_over:number;rating_score:number|null}};
export function byline(m:Pick<TicketDetail["messages"][number],"channel"|"author_type"|"author_name">,customer:string|null) {
  const ai=m.channel==="ai_agent" && m.author_type==="system";
  const contact=m.author_type==="contact";
  return {ai, author:ai?"AI agent":m.author_name || (contact?customer || "Customer":"System"),
    channel:contact?inboundLabel(m.channel):null};
}
export function attribution(r:Rating){
  return [r.agent && "Counts for "+r.agent.name,r.queue && (r.agent?"in ":"Counts for ")+r.queue.name].filter(Boolean).join(" ");
}
export function receiptText(r:Receipt){
  return ({sent:"Sent",delivered:"Delivered",read:"Read",failed:"Not delivered"})[r.status]+(r.kind==="template"?" (as the template)":"")+(r.status==="failed" && r.error?" · "+r.error:"");
}
export function windowHint(w:Extract<WhatsApp,{whatsapp:true}>,email:string|null) {
  const fallback=email?"Email fallback: "+email+".":"No email address is available for delivery.";
  if(!w.connected)return "WhatsApp is disconnected. "+fallback;
  if(w.window_open)return w.window_ends_at?"Replies go as written until "+new Date(w.window_ends_at).toLocaleString()+".":"Replies go as written.";
  return w.template_set?"More than 24 hours since they wrote. Replies go as your approved template until they write again.":"WhatsApp won't take a reply until the customer writes again. "+fallback;
}
export async function loadInsights(read:<T>(path:string)=>Promise<T>,ticket:TicketDetail){
  const base="tickets/"+ticket.id+"/";
  async function section<T>(enabled:boolean,path:string){
    if(!enabled)return;
    try{return await read<T>(base+path);}
    catch(e){if(e instanceof ApiError && [401,403,404].includes(e.status))throw e;return null;}
  }
  const [rating,agent,wa]=await Promise.all([
    section<{rating:Rating|null}>(ticket.status==="resolved","rating"),
    section<AgentHistory>(ticket.messages.some(m=>m.channel==="ai_agent"),"ai-agent"),
    section<WhatsApp>(ticket.messages.some(m=>m.channel==="whatsapp"),"whatsapp")
  ]);
  return {rating,agent,wa};
}
export type Insights=Awaited<ReturnType<typeof loadInsights>>;
