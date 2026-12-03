// Run with the API's tsx loader. Uses the same isolated test database as the API suite.
import "../../api/test/env.ts";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPool, requireEnv } from "../../../packages/db/src/index.ts";
import { loadConfig } from "../../api/src/config.ts";
import { provisionWorkspace } from "../../api/src/provision.ts";
import { buildApp } from "../../api/src/server.ts";
import { agentClient, loadPage, hitRoute } from "../src/liveData.ts";
import { composerFor, changeDraft, type Composer } from "../src/drafts.ts";
import { request } from "../src/agentApi.ts";

test("an agent signs in, opens a genuinely assigned ticket and follows a mentioned thread", async () => {
  const owner = createPool(requireEnv("DATABASE_OWNER_URL"));
  const pool = createPool(requireEnv("DATABASE_APP_URL"));
  const config = loadConfig();
  const app = await buildApp(pool,config);
  const nativeFetch = globalThis.fetch;
  const password = randomUUID();
  const slug = "mobile-" + randomUUID().slice(0,8);
  const agent = "agent@"+slug+".test", peer = "peer@"+slug+".test";
  const apiKey = "lxp_sk_sandbox_" + randomUUID().replaceAll("-","");
  const signal = new AbortController().signal;
  try {
    const fixture = await provisionWorkspace(owner,{
      name:"Mobile test",slug,ticketPrefix:"MOB",
      staff:[{email:agent,displayName:"Agent",role:"agent",password},{email:peer,displayName:"Peer",role:"admin",password}],
      teams:[{name:"Support",isFallback:true,members:[agent,peer]},{name:"Events",members:[agent,peer]}],
      application:{name:"Mobile fixture",slug:"sample",contextFields:[]},
      sandboxApiKey:apiKey,secretsKey:config.secretsKey,
    });
    const origin = await app.listen({port:0,host:"127.0.0.1"});
    let cookie="";
    // Node fetch has no cookie jar. This simulates only cookie transport, not OS persistence.
    globalThis.fetch = async (url,options) => {
      const headers=new Headers(options?.headers);
      if(cookie && options?.credentials==="include")headers.set("cookie",cookie);
      const res=await nativeFetch(url,{...options,headers});
      const issued=res.headers.getSetCookie()[0];
      if(issued)cookie=issued.split(";")[0];
      return res;
    };
    const signIn = (email:string) => request(origin,"staff/sessions",signal,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email,password,workspace:slug})});
    await signIn(peer);
    const client=agentClient(origin,"customer",signal);
    const made=await nativeFetch(origin+"/v1/tickets",{method:"POST",headers:{"Content-Type":"application/json",authorization:"Bearer "+apiKey,"idempotency-key":randomUUID()},body:JSON.stringify({customer:{name:"Customer",email:"test@example.invalid",external_user_id:"sample"},subject:"Mobile request",body:"Please help."})});
    assert.equal(made.status,201);
    const {id}=await made.json();
    const incoming=await loadPage(client,{screen:"Inbox",view:"unassigned"});
    assert.ok(incoming.kind==="queue" && incoming.tickets.some(t=>t.id===id));
    await client.post("tickets/"+id+"/assign",{assignee_id:fixture.memberships[agent]});
    const ch=await client.post("channels",{name:"handoffs"}) as {id:string};
    const post=await client.post("channels/"+ch.id+"/posts",{body:"@[Agent](member:"+fixture.memberships[agent]+") please review",ticket_id:id}) as {id:string};
    await signIn(agent);
    // Home is one summary: the assigned ticket is what needs them next, and the mention is waiting in Activity.
    const home=await loadPage(client,{screen:"Home"});
    assert.ok(home.kind==="home" && home.summary.next.some(t=>t.id===id));
    assert.ok(home.kind==="home" && home.summary.counts.mine===1 && home.summary.counts.unread>=1 && home.summary.activity.length>=1);
    const queue=await loadPage(client,{screen:"Inbox",view:"mine"});
    assert.ok(queue.kind==="queue" && queue.tickets.some(t=>t.id===id));
    // Use the same list, counts and move endpoints used by the desk and phone.
    const source = queue.counts.teams.find(t=>t.name==="Support")!;
    const events = queue.counts.teams.find(t=>t.name==="Events")!;
    for(let n=0;n<6;n++) {
      const extra=await nativeFetch(origin+"/v1/tickets",{method:"POST",headers:{"Content-Type":"application/json",authorization:"Bearer "+apiKey,"idempotency-key":randomUUID()},body:JSON.stringify({customer:{name:"Customer",external_user_id:"sample"},subject:"Assigned request "+n,body:"Please help."})});
      assert.equal(extra.status,201);
      const ticket=await extra.json();
      await client.post("tickets/"+ticket.id+"/assign",{assignee_id:fixture.memberships[agent],team_id:source.id});
    }
    const saved=await client.post("views",{name:"My work",record:"requests",filters:{assignee:"me"}}) as {id:string};
    const list=await loadPage(client,{screen:"Saved views"});
    assert.ok(list.kind==="views" && list.views.some(v=>v.id===saved.id));
    const results=await loadPage(client,{screen:"Saved view",id:saved.id});
    assert.ok(results.kind==="view" && results.total===7);
    for(const [target,expectedEvents] of [[events,1],[source,0],[events,1]] as const) {
      await client.post("tickets/"+id+"/assign",{team_id:target.id});
      const team=await loadPage(client,{screen:"Inbox",view:"team",teamId:events.id});
      assert.ok(team.kind==="queue");
      assert.equal(team.tickets.length,expectedEvents);
      assert.equal(team.counts.mine,7);
      assert.equal(team.counts.teams.find(q=>q.id===source.id)?.open_count,7-expectedEvents);
      assert.equal(team.counts.teams.find(q=>q.id===events.id)?.open_count,expectedEvents);
      const detail=await loadPage(client,{screen:"Ticket",id,desk:"customer"});
      assert.ok(detail.kind==="ticket" && detail.ticket.assignee_id===fixture.memberships[agent]);
    }
    await client.post("tickets/"+id+"/priority",{priority:"urgent"});
    const urgent=await loadPage(client,{screen:"Ticket",id,desk:"customer"});
    assert.ok(urgent.kind==="ticket" && urgent.ticket.priority==="urgent");
    const all=await loadPage(client,{screen:"Inbox",view:"all"});
    const waiting=await loadPage(client,{screen:"Inbox",view:"waiting_on_customer"});
    assert.ok(all.kind==="queue" && all.tickets.length===7);
    assert.ok(waiting.kind==="queue" && waiting.tickets.length===0);
    const store = new Map<string, Composer>();
    const draft = composerFor(store, id);
    changeDraft(draft, "internal", "Checking with team");
    const recovered = composerFor(store, id);
    const note = recovered.drafts.internal;
    const path = "tickets/" + id + "/messages";
    const payload = {body: note.text, visibility: recovered.audience};
    const connected = globalThis.fetch;
    globalThis.fetch = async () => { throw new TypeError("Wi-Fi disconnected"); };
    await assert.rejects(client.post(path, payload, note.sendKey), /disconnected/);
    globalThis.fetch = async (...args) => {
      const accepted = await connected(...args);
      assert.equal(accepted.status, 201);
      throw new TypeError("Response lost after commit");
    };
    await assert.rejects(client.post(path, payload, note.sendKey), /after commit/);
    globalThis.fetch = connected;
    const [retry, duplicate] = await Promise.all([
      client.post(path, payload, note.sendKey), client.post(path, payload, note.sendKey),
    ]);
    assert.deepEqual(retry, duplicate);
    await assert.rejects(client.post(path, {...payload, visibility:"public"}, note.sendKey), {status:422});
    const afterRetry = await loadPage(client, {screen:"Ticket",id,desk:"customer"});
    assert.equal(afterRetry.kind, "ticket");
    if (afterRetry.kind === "ticket") {
      const notes = afterRetry.ticket.messages.filter(m => m.body === note.text);
      assert.equal(notes.length, 1);
      assert.equal(notes[0].visibility, "internal");
    }
    const publicReply={body:"We have the details",visibility:"public",attachment_ids:[]};
    const publicKey=randomUUID();
    globalThis.fetch=async (...args)=>{
      const accepted=await connected(...args);
      assert.equal(accepted.status,201);
      throw new TypeError("Cellular response lost");
    };
    try{await assert.rejects(client.post(path,publicReply,publicKey),/response lost/);}
    finally{globalThis.fetch=connected;}
    await client.post(path,publicReply,publicKey);
    const detail=await loadPage(client,{screen:"Ticket",id,desk:"customer"});
    assert.ok(detail.kind==="ticket" && detail.ticket.waiting_on==="customer" && detail.ticket.messages.some(m=>m.visibility==="internal"));
    assert.equal(detail.ticket.messages.filter(m=>m.visibility==="public"&&m.body===publicReply.body).length,1);
    const activity=await loadPage(client,{screen:"Activity"});
    assert.ok(activity.kind==="activity" && activity.items.some(a=>a.where?.type==="channel" && a.where.thread_id===post.id));
    await client.post("channels/"+ch.id+"/posts",{body:"Received",parent_id:post.id});
    const thread=await loadPage(client,{screen:"Thread",id:post.id,channel:"handoffs"});
    assert.ok(thread.kind==="posts" && thread.posts.some(p=>p.body==="Received"));
    await client.post("activity/read",{thread_id:post.id});
    const directory=await client.read<{teams:{name:string}[]}>("directory");
    assert.ok(directory.teams.some(t=>t.name==="Support"));
    await client.post("tickets/"+id+"/resolve",{resolution_reason:"Replacement delivered"});
    const closed=await loadPage(client,{screen:"Ticket",id,desk:"customer"});
    assert.ok(closed.kind==="ticket" && closed.ticket.status==="resolved");
    assert.equal(closed.ticket.resolution_reason,"Replacement delivered");
    const search=await loadPage(client,{screen:"Search",query:"Mobile request"});
    assert.ok(search.kind==="workspaceSearch");
    const found=search.results.find(item=>item.type==="requests" && item.open.kind==="request" && item.open.ticket_id===id);
    assert.ok(found);
    assert.deepEqual(hitRoute(found),{screen:"Ticket",id,desk:"customer",focus:undefined});
    const history=await loadPage(client,{screen:"Customer history",desk:"customer",contactId:closed.ticket.contact_id});
    assert.ok(history.kind==="search" && history.tickets.some(t=>t.id===id && t.status==="resolved"));
    const unrelated=await loadPage(client,{screen:"Customer history",desk:"customer",contactId:randomUUID()});
    assert.ok(unrelated.kind==="search" && !unrelated.tickets.length);
    await request(origin,"staff/sessions",signal,{method:"DELETE"});
    await assert.rejects(loadPage(client,{screen:"Inbox"}),{status:401});

    // Exercise the native API contract independently of the browser cookie jar.
    const session=await request<{token:string}>(origin,"staff/app-sessions",signal,{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:agent,password,workspace:slug})
    });
    assert.ok(session?.token.startsWith("lxp_st_"));
    globalThis.fetch=(url,options)=>{
      const headers=new Headers(options?.headers);
      headers.set("Authorization","Bearer "+session.token);
      return nativeFetch(url,{...options,headers,credentials:"omit"});
    };
    const members={member_ids:[fixture.memberships[peer]]};
    const dm=await client.post("direct",members) as {id:string;label:string;kind:string};
    assert.equal(dm.kind,"direct");
    assert.equal(dm.label,"Peer");
    assert.equal((await client.post("direct",members) as {id:string}).id,dm.id);
    const message=await client.post("channels/"+dm.id+"/posts",{body:"Can you review?",ticket_id:id}) as {id:string};
    const postPath="posts/"+message.id;
    const reaction=await client.post(postPath+"/reactions",{emoji:"👍",on:true}) as {reactions:{mine:boolean;count:number}[]};
    assert.equal(reaction.reactions[0]?.mine,true);
    assert.equal(reaction.reactions[0]?.count,1);
    await client.post(postPath+"/reactions",{emoji:"👍",on:false});
    await client.mutate("PATCH",postPath,{body:"Review complete"});
    await client.mutate("PATCH",postPath,{ticket_id:null});
    const updated=await loadPage(client,{screen:"Thread",id:message.id,channel:dm.label});
    assert.ok(updated.kind==="posts" && updated.posts[0]?.body==="Review complete");
    assert.equal(updated.posts[0]?.record,null);
    assert.deepEqual(updated.posts[0]?.reactions,[]);
    await client.mutate("PUT","channels/"+dm.id+"/notify",{notify:"none"});
    await request(origin,"staff/app-sessions",signal,{method:"DELETE"});
    await assert.rejects(loadPage(client,{screen:"Inbox"}),{status:401});
  } finally {
    globalThis.fetch=nativeFetch;
    await app.close();await pool.end();await owner.end();
  }
});
