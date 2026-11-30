import assert from "node:assert/strict";
import test from "node:test";
import {activityDestination,agentClient,loadPage} from "../src/liveData";
test("activity routes cover personal mentions, incidents, alerts and revoked access",()=>{
  const alert={type:"alert" as const,alert_id:"a",title:"Incident rate"};
  assert.deepEqual(activityDestination({id:"3",accessible:true,where:alert}),{screen:"Alert",id:"a",activityId:"3"});
  assert.equal(activityDestination({accessible:false,where:alert}),undefined);
  assert.deepEqual(activityDestination({id:"4",accessible:true,where:{type:"incident",title:"Delay",desk:"employee",incident_id:"i"}}),{screen:"Incident",id:"i",desk:"employee",activityId:"4"});
});
test("mobile sends scoped channel and Activity requests and preserves pagination",async()=>{
  const original=globalThis.fetch, seen:{path:string;method:string;desk:string|null;body:unknown}[]=[];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input)), path=url.pathname.replace("/v1/agent/","");
    seen.push({path:path+url.search,method:init?.method??"GET",desk:new Headers(init?.headers).get("x-desk"),body:init?.body?JSON.parse(String(init.body)):null});
    let payload:unknown={};
    if(path==="activity")payload={items:[],next:"37"};
    if(path==="channels/c/posts")payload={posts:[],pinned:[{id:"p"}],next:"36"};
    if(path==="channels/c")payload={id:"c",archived_at:null,my_role:"owner"};
    return Response.json(payload);
  };
  try {
    const c=agentClient("https://mobile.invalid","employee",new AbortController().signal);
    const feed=await loadPage(c,{screen:"Activity",filter:"mentions",cursor:"41"});
    assert.ok(feed.kind==="activity"&&feed.next==="37");
    const page=await loadPage(c,{screen:"Channel",id:"c",name:"help",cursor:"42"});
    assert.ok(page.kind==="posts"&&page.channel.my_role==="owner"&&page.pinned[0].id==="p"&&page.next==="36");
    await c.mutate("PUT","channels/c/notify",{notify:"mentions"});
    await c.mutate("PATCH","posts/p",{body:"edited"});
    await c.mutate("DELETE","posts/p");
    assert.deepEqual(seen.map(r=>r.path),["activity?limit=40&filter=mentions&before=41","channels/c/posts?limit=40&before=42","channels/c","channels/c/notify","posts/p","posts/p"]);
    assert.deepEqual(seen.slice(-3).map(r=>r.method),["PUT","PATCH","DELETE"]);
    assert.ok(seen.every(r=>r.desk==="employee"));
  }finally{globalThis.fetch=original;}
});
