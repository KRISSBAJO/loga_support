import React from "react";
import {Alert,Linking,Pressable,StyleSheet,Text,View} from "react-native";
import type {TicketDetail} from "./liveData";
import {byline,attribution,receiptText,turnLabels,windowHint,type Insights,type Reports} from "./requestInsights";

export function MessageByline({message:m,customer}:{message:Pick<TicketDetail["messages"][number],"channel"|"author_type"|"author_name"|"visibility">;customer:string|null}){
  const author=byline(m,customer);
  return <View style={s.byline}>
    {author.ai && <Text accessible={false} style={s.avatar}>✦</Text>}
    <Text style={s.strong}>{author.author}</Text>
    {author.ai && m.visibility==="public" && <Text style={s.badge}>AI</Text>}
    {!!author.channel && <Text style={s.meta}>{author.channel}</Text>}
    {m.visibility==="internal" && <Text style={s.badge}>Private note</Text>}
  </View>;
}

function Card({title,children}:{title:string;children:React.ReactNode}){
  return <View style={s.card}><Text accessibilityRole="header" style={s.heading}>{title}</Text>{children}</View>;
}
function Link({title,url}:{title:string;url:string}){
  if(!/^https?:\/\//i.test(url))return <Text>{title}</Text>;
  return <Pressable accessibilityRole="link" onPress={()=>void Linking.openURL(url).catch(()=>Alert.alert("Unable to open link"))} style={s.link}><Text style={s.accent}>{title}</Text></Pressable>;
}
export function RequestSections({insights,email}:{insights:Insights;email:string|null}){
  const {rating,agent,wa}=insights,r=rating?.rating;
  return <>
    {rating===null && <Text>Rating unavailable. Pull to refresh.</Text>}
    {r && <Card title="Customer rating">
      {r.score===null?<Text>Asked, no answer yet</Text>:<Text style={[s.score,{color:r.score>=4?"#19654E":r.score<=2?"#983838":"#60596A"}]}>{r.score}/5 · {r.label}</Text>}
      {!!r.comment && <Text selectable>{r.comment}</Text>}
      {!!attribution(r) && <Text style={s.meta}>{attribution(r)}</Text>}
    </Card>}
    {agent===null && <Text>AI history unavailable. Pull to refresh.</Text>}
    {agent && <Card title="AI agent">{agent.turns.map((t,i)=><View key={t.reply_message_id??i} style={s.row}>
      <Text style={s.strong}>{turnLabels[t.status]}</Text>
      {!!(t.finished_at || (t.status==="handed_over" && agent.handed_over_at)) && <Text style={s.meta}>{new Date(t.finished_at??agent.handed_over_at!).toLocaleString()}</Text>}
      {t.status==="handed_over" && !!t.reason && <Text>{t.reason}</Text>}
      {!!t.sources.length && <Text style={s.meta}>Based on</Text>}
      {t.sources.map((a,j)=><Link key={j} title={a.title} url={a.url}/>)}
    </View>)}</Card>}
    {wa===null && <Text>WhatsApp delivery unavailable. Pull to refresh.</Text>}
    {wa?.whatsapp && <Card title="WhatsApp"><Link title={wa.phone} url={"https://wa.me/"+wa.phone.replace(/\D/g,"")}/>
      <Text>{windowHint(wa,email)}</Text>{wa.replies[0] && <Text style={s.meta}>Latest reply · {receiptText(wa.replies[0])}</Text>}
    </Card>}
  </>;
}
export function ReportCards({report,open}:{report:Reports;open:(id:string)=>void}){
  const r=report.satisfaction,a=report.ai_agent;
  const change=r?.score!=null && r.previous_score!=null?r.score-r.previous_score:null;
  return <>
    {r && <Card title="Customer satisfaction"><Text style={s.score}>{r.score==null?"No ratings yet":r.score+"% Good or Great"}</Text>
      {change!=null && <Text>{change>0?"+":""}{change} percentage points vs. previous period</Text>}
      {r.response_rate!=null && <Text>Response rate · {r.response_rate}%</Text>}
      {r.average!=null && <Text>Average rating · {r.average}/5</Text>}
      {!!r.recent.length && <Text style={s.strong}>Recent ratings</Text>}
      {r.recent.map(item=><Pressable accessibilityRole="button" key={item.ticket_id} style={s.row} onPress={()=>open(item.ticket_id)}>
        <Text style={s.meta}>{item.reference} · {item.label} ({item.score}/5)</Text><Text style={s.accent}>{item.subject}</Text>
        {!!item.comment && <Text>{item.comment}</Text>}
      </Pressable>)}
    </Card>}
    {!!a?.requests && <Card title="AI agent"><Text style={s.score}>{a.requests} requests</Text>
      <Text>Resolved without a person · {a.resolution_rate==null?"—":a.resolution_rate+"%"}</Text>
      <Text>Handed to the team · {a.handed_over}</Text>
      <Text>Rated Good or Great · {a.rating_score==null?"—":a.rating_score+"%"}</Text>
    </Card>}
  </>;
}
const s=StyleSheet.create({
  byline:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:7},
  avatar:{backgroundColor:"#F1EAF8",color:"#63457C",borderRadius:12,padding:5},badge:{color:"#594165",backgroundColor:"#F5EFF8",paddingHorizontal:6,borderRadius:4,fontSize:12},
  card:{backgroundColor:"white",borderRadius:16,borderColor:"#DED8DF",borderWidth:StyleSheet.hairlineWidth,padding:16,gap:8,marginVertical:6},
  heading:{fontSize:17,fontWeight:"600",color:"#302732"},score:{fontSize:22,fontWeight:"600",color:"#302732"},
  meta:{color:"#665C69",fontSize:13},strong:{fontWeight:"600"},row:{borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#DED8DF",paddingVertical:10,gap:4},
  link:{minHeight:44,justifyContent:"center"},accent:{color:"#62477C",fontWeight:"600"}
});
