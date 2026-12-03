import {RelayLoading} from "./RelayLoading";
import React, {useState} from "react";
import {Linking, Pressable, StyleSheet, Text, TextInput, View} from "react-native";
import {getDocumentAsync} from "expo-document-picker";
import {ApiError, request} from "./agentApi";
import {agentClient, type Article, type FileInfo, type TicketDetail} from "./liveData";

type Client = ReturnType<typeof agentClient>;
type Actions = {busy:boolean; run:(job:(client:Client)=>Promise<void>)=>void};
export function Tool({label,press,disabled}:{label:string;press:()=>void;disabled?:boolean}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={press} style={[s.tool,disabled && {opacity:0.5}]}><Text style={s.link}>{label}</Text></Pressable>;
}
export const scanLabel = (file:FileInfo) => ({pending:"Scanning",clean:"Ready",quarantined:"Blocked"})[file.scan_status];

export function TicketContext({ticket,canWork,ai,run,busy,portal,openOrganization}:{openOrganization:(id:string)=>void;ticket:TicketDetail;canWork:boolean;ai:boolean;portal?:string}&Actions) {
  const [task,setTask]=useState("");
  const [summary,setSummary]=useState("");
  const employee=ticket.employee;
  return <View style={s.group}>
    <Text style={s.heading}>{ticket.customer_name || ticket.customer_email || "Customer"}</Text>
    {ticket.organization && <Tool label={ticket.organization.name+" · "+ticket.organization.other_open+" other open requests"} press={()=>openOrganization(ticket.organization!.id)}/>}
    {!!ticket.organization?.notes && <Text>{ticket.organization.notes}</Text>}
    {!!ticket.verified_context?.fields.length && <View style={s.group}>
      <Text style={s.heading}>{ticket.application_name ?? "Application"} facts</Text>
      {ticket.verified_context.fields.map(f=><Text key={f.key}>{f.label}: {String(f.value)}</Text>)}
      <Text style={s.meta}>Captured {new Date(ticket.verified_context.captured_at).toLocaleString()}</Text>
    </View>}
    {ai && canWork && <Tool label="Summarize request" disabled={busy} press={()=>run(async c=>{
      const answer=await c.post("tickets/"+ticket.id+"/ai/summary",{}) as {text:string}; setSummary(answer.text);
    })}/>}
    {!!summary && <Text selectable>{summary}</Text>}
    {employee && <View style={s.group}>
      <Text style={s.heading}>{employee.service.name}</Text>
      {employee.answers.map((a,i)=><Text key={i}>{a.label}: {String(a.value)}</Text>)}
      {employee.approval && <Text>Approval: {employee.approval.status}{employee.approval.approver ? " · "+employee.approval.approver : ""}</Text>}
      {employee.approval && portal?.startsWith("https://") && <Tool label="Open employee portal for approvals" press={()=>run(async()=>{await Linking.openURL(portal);})}/>}
      <Text style={s.heading}>Tasks · {employee.tasks.filter(t=>t.done_at).length}/{employee.tasks.length} complete</Text>
      {employee.tasks.map(t=><Tool key={t.id} label={(t.done_at?"Completed: ":"Open: ")+t.title} disabled={busy||!canWork}
        press={()=>run(async c=>{await c.mutate("PATCH","tasks/"+t.id,{done:!t.done_at});})}/>)}
      {canWork && <><TextInput accessibilityLabel="Employee task title" placeholder="New task" value={task} onChangeText={setTask} maxLength={200} style={s.field}/>
        <Tool label="Add task" disabled={busy||!task.trim()} press={()=>run(async c=>{await c.post("tickets/"+ticket.id+"/tasks",{title:task.trim()});setTask("");})}/></>}
    </View>}
  </View>;
}

export function ReplyTools({id,origin,desk,signal,ai,publicReply,files,onFiles,insert,run,busy}:{
  id:string;origin:string;desk:string;signal:()=>AbortSignal;ai:boolean;publicReply:boolean;files:FileInfo[];
  onFiles:(files:FileInfo[])=>void;insert:(text:string)=>void;
}&Actions) {
  const [mode,setMode]=useState<"saved"|"articles"|null>(null);
  const [replies,setReplies]=useState<{id:string;title:string;body:string}[]>([]);
  const [articles,setArticles]=useState<Article[]>([]);
  const [query,setQuery]=useState("");
  const [progress,setProgress]=useState("");
  const [uploadIssue,setUploadIssue]=useState("");
  async function check(c:Client,file:FileInfo):Promise<FileInfo> {
    try {await c.read("attachments/"+file.id+"/link");return {...file,scan_status:"clean"};}
    catch(e){if(e instanceof ApiError && e.code==="attachment_quarantined") return {...file,scan_status:"quarantined"};
      if(e instanceof ApiError && e.code==="attachment_not_ready") return file;throw e;}
  }
  return <View style={s.group}>
    <View style={s.tools}>
      <Tool label="Saved replies" disabled={busy} press={()=>run(async c=>{setMode("saved");setReplies((await c.read<{saved_replies:typeof replies}>("saved-replies")).saved_replies);})}/>
      <Tool label="Knowledge" disabled={busy} press={()=>{setMode(mode==="articles"?null:"articles");}}/>
      {ai && publicReply && <Tool label="Suggest reply" disabled={busy} press={()=>run(async c=>{const a=await c.post("tickets/"+id+"/ai/draft",{}) as {text:string};insert(a.text);})}/>}
      <Tool label="Attach file" disabled={busy||files.length>=5} press={()=>run(async()=>{
        const uploadSignal=signal();
        setUploadIssue("");
        const picked=await getDocumentAsync({copyToCacheDirectory:true,multiple:false,base64:false});
        if(picked.canceled || uploadSignal.aborted) return;
        const asset=picked.assets[0];
        if((asset.size??0)>10*1024*1024) throw new ApiError(413,"Choose a file under 10 MiB.");
        setProgress("Uploading "+asset.name);
        try {
          const body=asset.file ?? await (await fetch(asset.uri,{signal:uploadSignal})).blob();
          const uploaded=await request<FileInfo>(origin,"agent/attachments?filename="+encodeURIComponent(asset.name),uploadSignal,{
            method:"POST",headers:{"Content-Type":"application/octet-stream","x-desk":desk},body});
          if(!uploaded) throw new Error("Upload did not return a file.");
          onFiles([...files,uploaded]);
        } catch(error){
          if(!uploadSignal.aborted)setUploadIssue(asset.name+" was not added to this draft. Choose the file again to retry.");
          throw error;
        } finally {setProgress("");}
      })}/>
    </View>
    {!!progress && <RelayLoading size="inline" label={progress}/>}
    {!!uploadIssue && <Text accessibilityRole="alert">{uploadIssue}</Text>}
    {files.map(f=><View key={f.id}><Text>{f.filename} · {scanLabel(f)}</Text>
      <Tool label={"Remove "+f.filename} disabled={busy} press={()=>onFiles(files.filter(item=>item.id!==f.id))}/></View>)}
    {files.some(f=>f.scan_status==="pending") && <Tool label="Check scan status" disabled={busy} press={()=>run(async c=>{
      onFiles(await Promise.all(files.map(f=>f.scan_status==="pending"?check(c,f):f)));
    })}/>}
    {mode==="saved" && <View>{replies.length===0 && <Text>No saved replies.</Text>}{replies.map(r=><Tool key={r.id} label={r.title} disabled={busy} press={()=>{insert(r.body);setMode(null);}}/>)}</View>}
    {mode==="articles" && <View><TextInput style={s.field} accessibilityLabel="Find a knowledge article" placeholder="Find an article" value={query} onChangeText={setQuery}/>
      <Tool label="Search articles" disabled={busy} press={()=>run(async c=>{setArticles((await c.read<{articles:Article[]}>("articles?q="+encodeURIComponent(query.trim()))).articles);})}/>
      {articles.filter(a=>!publicReply||a.status==="published").map(a=><Tool key={a.id} label={"Insert "+a.title} disabled={busy} press={()=>run(async c=>{
        const article=await c.read<Article>("articles/"+a.id);
        if(publicReply && article.status!=="published") throw new ApiError(409,"This article is no longer published.");
        insert(article.body);setMode(null);
      })}/>)}</View>}
  </View>;
}
const s=StyleSheet.create({group:{gap:8},tools:{flexDirection:"row",flexWrap:"wrap",gap:8},tool:{minHeight:44,justifyContent:"center",paddingHorizontal:4},
  heading:{fontSize:16,fontWeight:"500",color:"#342A38"},link:{color:"#644579",fontWeight:"500"},meta:{fontSize:12,color:"#685F6B"},
  field:{minHeight:44,borderWidth:1,borderRadius:10,borderColor:"#DBD3DE",paddingHorizontal:12}});
