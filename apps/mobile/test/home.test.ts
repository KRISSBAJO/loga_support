import test from "node:test";
import assert from "node:assert/strict";
import {agentClient,loadPage} from "../src/liveData";
import {ApiError,type Profile} from "../src/agentApi";

const me:Profile={membership_id:"m",display_name:"Chris B",desk:"employee",workspace:{slug:"x",name:"LogaXP"},role_name:"Agent",permissions:[],demo:false,billing:{paused:false}};
const base=agentClient("https://mobile.invalid",me.desk,new AbortController().signal);
test("Home uses the new endpoint directly when available",async()=>{
  const result=await loadPage({...base,read:async<T>(path:string)=>{assert.equal(path,"home");return {counts:{mine:3},channels:[]} as T;}},{screen:"Home"},me);
  assert.ok(result.kind==="home" && result.summary.counts.mine===3);
});
test("older staging serves real queue data, scope and unread counts",async()=>{
  const data:Record<string,unknown>={
    "tickets?view=mine":{tickets:[{id:"mine",waiting_on:"team",next_response_due_at:null}],next_cursor:"2"},
    "tickets?view=unassigned":{tickets:[]},
    "activity?filter=unread&limit=4":{items:[]},
    "activity/unread":{unread:5},
    channels:{channels:[]}
  };
  const result=await loadPage({...base,read:async<T>(path:string)=>{if(path==="home")throw new ApiError(404,"missing");assert.ok(path in data);return data[path] as T;}},{screen:"Home"},me);
  assert.ok(result.kind==="home");
  assert.equal(result.summary.next[0].desk,"employee");
  assert.equal(result.summary.counts.unread,5);
  assert.equal(result.summary.partial?.mineMore,true);
});
test("Home propagates session or server errors",async()=>{
  for(const status of [401,403,500]){
    await assert.rejects(loadPage({...base,read:async(path:string)=>{assert.equal(path,"home");throw new ApiError(status,"failed");}},{screen:"Home"},me),{status});
  }
});

test("Home resolves the names of direct conversations from the channel list",async()=>{
  const data:Record<string,unknown>={
    home:{channels:[{id:"conversation",name:"dm-123",unread:2}]},
    channels:{channels:[{id:"conversation",kind:"direct",label:"Kemi"}]}
  };
  const result=await loadPage({...base,read:async<T>(path:string)=>data[path] as T},{screen:"Home"},me);
  assert.ok(result.kind==="home");
  assert.equal(result.summary.channels[0].label,"Kemi");
});
