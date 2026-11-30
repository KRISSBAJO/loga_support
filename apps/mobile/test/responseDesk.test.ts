import assert from "node:assert/strict";
import test from "node:test";
import {agentClient, alertStates, loadPage} from "../src/liveData";

test("every alert filter reads the scoped server inbox, and incidents use the selected desk",async()=>{
  const original=globalThis.fetch;
  const seen:string[]=[];
  globalThis.fetch=async(input,init)=>{
    const url=new URL(String(input));
    assert.equal(new Headers(init?.headers).get("x-desk"),"employee");
    seen.push(url.pathname+url.search);
    const row={id:"a",title:"Booking delayed",status:"firing"};
    return Response.json(url.pathname.endsWith("/alerts")?{alerts:[row]}:{incidents:[row]});
  };
  try {
    const client=agentClient("https://mobile.invalid","employee",new AbortController().signal);
    for(const state of Object.keys(alertStates) as (keyof typeof alertStates)[]){
      const page=await loadPage(client,{screen:"Alerts",state});
      assert.ok(page.kind==="responseList"&&page.rows[0].title==="Booking delayed");
      assert.equal(seen.at(-1),"/v1/agent/alerts?state="+state);
    }
    const incidents=await loadPage(client,{screen:"Incidents"});
    assert.ok(incidents.kind==="responseList"&&incidents.rows[0].id==="a");
    assert.equal(seen.at(-1),"/v1/agent/incidents");
  }finally{globalThis.fetch=original;}
});
