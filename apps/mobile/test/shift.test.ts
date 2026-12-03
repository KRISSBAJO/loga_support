import assert from "node:assert/strict";
import test from "node:test";
import {agentClient} from "../src/liveData";
import {canLeadShift,loadShift} from "../src/shiftData";
import type {Profile} from "../src/agentApi";
import {composerFor,changeDraft,changeFiles} from "../src/drafts";

const profile={membership_id:"m",desk:"customer",role:"agent",permissions:["reports.view"]} as Profile;
test("reports alone do not put lead tools on Home; queue leadership follows the active desk",async()=>{
  const real=globalThis.fetch;
  try{
    globalThis.fetch=async()=>Response.json({teams:[{lead_id:"m",desk:"employee"}]});
    const client=agentClient("https://example.invalid","customer",new AbortController().signal);
    assert.equal(await canLeadShift(client,profile),false);
    assert.equal(await canLeadShift(client,{...profile,desk:"employee"}),true);
    await assert.rejects(loadShift(client,{screen:"Shift overview"},profile),/queue lead/);
  }finally{globalThis.fetch=real;}
});
test("busiest queue is ranked by open work and its drilldown includes a late ticket on the second page",async()=>{
  const real=globalThis.fetch;
  try{
    globalThis.fetch=async(input,init)=>{
      const url=new URL(String(input));
      assert.equal(new Headers(init?.headers).get("x-desk"),"customer");
      if(url.pathname.endsWith("reports"))return Response.json({open_now:{unassigned:1,overdue:1},totals:{},range:{}});
      if(url.pathname.endsWith("inbox-counts"))return Response.json({teams:[{id:"a",name:"A",open_count:2},{id:"b",name:"B",open_count:210}]});
      if(url.pathname.endsWith("preview")){
        const body=JSON.parse(String(init?.body));
        if(body.record==="incidents")return Response.json({rows:[],total:0});
        assert.equal(body.filters.team_id,"b");assert.equal(body.filters.waiting_on,"team");assert.equal(body.filters.due,"overdue");
        return Response.json({rows:[],total:201});
      }
      assert.equal(url.searchParams.get("team_id"),"b");
      const late={id:"t",reference:"B-1",subject:"Refund",status:"open",waiting_on:"team",next_response_due_at:"2020-01-01T00:00:00Z"};
      return Response.json(url.searchParams.has("cursor")?{tickets:[late]}:{tickets:[{...late,id:"x",waiting_on:"customer"}],next_cursor:"next"});
    };
    const client=agentClient("https://example.invalid","customer",new AbortController().signal);
    const admin={...profile,role:"admin"};
    const overview=await loadShift(client,{screen:"Shift overview"},admin);
    assert.ok(overview.kind==="overview" && overview.queues[0].id==="b");
    const work=await loadShift(client,{screen:"Shift records",list:"overdue",team:"b"},admin);
    assert.ok(work.kind==="shiftRecords");assert.deepEqual(work.records.rows.map(r=>r.id),["t"]);
  }finally{globalThis.fetch=real;}
});
test("an unconfirmed draft keeps its original payload and retry key across navigation; another session starts empty",()=>{
  const session=new Map(),c=composerFor(session,"customer/t");changeDraft(c,"public","Original");
  const key=c.drafts.public.sendKey;c.drafts.public.awaitingReceipt=true;
  changeDraft(c,"public","Changed");changeFiles(c,"public",[{id:"f",filename:"file",scan_status:"clean"}]);
  const recovered=composerFor(session,"customer/t");assert.equal(recovered.drafts.public.text,"Original");
  assert.equal(recovered.files?.public,undefined);assert.equal(recovered.drafts.public.sendKey,key);
  assert.equal(composerFor(new Map(),"customer/t").drafts.public,undefined);
});
