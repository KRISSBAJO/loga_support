export type MemberChoice = {id:string; display_name:string};
export type OwnerChoice = MemberChoice & {
  responsibilities?:string|null;
  away_until?:string|null;
  queues?:string[];
  queue_tags?:{name:string;color:string}[];
};

export function handoffChoices(members:MemberChoice[],directory:OwnerChoice[],queue?:string|null) {
  const profiles=new Map(directory.map(person=>[person.id,person]));
  const rank=(person:OwnerChoice)=>Number(!!person.away_until)*2 + Number(!queue || !person.queues?.includes(queue));
  return members.map(member=>({...profiles.get(member.id),...member}))
    .sort((a,b)=>rank(a)-rank(b)||a.display_name.localeCompare(b.display_name));
}

export type Viewer = {membership_id:string; display_name:string; state:"typing"|"viewing"};
export function presenceLabel(viewers:Viewer[],self:string) {
  const others=viewers.filter(v=>v.membership_id!==self);
  const writing=others.filter(v=>v.state==="typing");
  const group=writing.length?writing:others;
  if(!group.length)return "";
  const names=group.length===1?group[0].display_name:group.length===2?group.map(v=>v.display_name).join(" and "):group[0].display_name+" and "+(group.length-1)+" others";
  return names+(group.length===1?" is ":" are ")+(writing.length?"writing":"viewing this request")+".";
}
