import type {agentClient} from "./liveData";

export const channelNames:Record<string,string>={portal:"Help center",widget:"Widget",api:"API",email:"Email",whatsapp:"WhatsApp",messenger:"Messenger",instagram:"Instagram",telegram:"Telegram",sms:"SMS",phone:"Phone"};
export function inboundLabel(channel?:string){
  switch(channel){
    case "email": return "by email";
    case "sms": return "by SMS";
    case "phone": return "phone";
    case "whatsapp": case "messenger": case "instagram": case "telegram": return "on "+channelNames[channel];
    default:return null;
  }
}
export type ReplyBy={next:string;note:string|null;email:string|null;phone:string|null;reply_by:string|null;options:string[];can_choose:boolean};
export function destination(r:ReplyBy){
  if(r.next==="email")return {label:"Send reply and email",detail:"Notify by email"+(r.email?" · "+r.email:"")};
  if(r.next==="help_center")return {label:"Post in help center",detail:"Visible in the help center only"};
  const channel=channelNames[r.next]??r.next;
  return {label:"Send on "+channel,detail:"Reply on "+channel+((r.next==="sms"||r.next==="whatsapp")&&r.phone?" · "+r.phone:"")};
}
export type Person={id:string;name:string|null;email:string|null;phone:string|null;requests:number;channels:string[]};
export type Customer=Person & {employee:boolean;accounts:{channel:string;handle:string|null}[];recent_requests:{id:string;subject:string;reference:string}[];possible_matches:(Person & {reason:string})[]};
export async function customerProfile(read:ReturnType<typeof agentClient>["read"],id:string){
  const seen=new Set<string>();
  while(!seen.has(id)){
    seen.add(id);
    const value=await read<Customer|{merged_into_id:string}>("customers/"+encodeURIComponent(id));
    if(!("merged_into_id" in value))return value;
    id=value.merged_into_id;
  }
  throw new Error("Customer profile could not be resolved.");
}
export type Call={id:string;direction:string;status:string;who:string|null;duration_seconds:number|null;recording_seconds:number|null;has_recording:boolean;created_at:string};
export type Calls={calls:Call[];can_call:boolean;why_not:string|null};
export function callLine(c:Call){
  const who=c.who||"A teammate";
  const seconds=c.status==="voicemail"?c.recording_seconds:c.duration_seconds;
  const time=seconds==null?"":" ("+Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0")+")";
  if(c.direction==="in"){
    if(c.status==="answered")return "Answered by "+who+time;
    if(c.status==="voicemail")return "Missed call, voicemail"+time;
    if(c.status==="missed")return "Missed call, no message";
  }else{
    if(c.status==="answered")return who+" called them back"+time;
    if(c.status==="missed")return who+" called back. No answer.";
    if(c.status==="failed")return who+" tried to call back. Their own phone wasn't answered.";
  }
  return c.status==="ringing"?"Calling now":c.status;
}
