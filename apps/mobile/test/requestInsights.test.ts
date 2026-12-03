import assert from "node:assert/strict";
import test from "node:test";
import {byline,loadInsights,windowHint,type Insights} from "../src/requestInsights";
import type {TicketDetail} from "../src/liveData";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";

// Render the production cards with lightweight host elements in the Node test process.
const nativePath=require.resolve("react-native");
const host=(props:{children?:React.ReactNode})=>React.createElement("div",null,props.children);
const mockModule=new (require("node:module").Module)(nativePath);
mockModule.exports={View:host,Text:host,Pressable:host,StyleSheet:{create:(styles:unknown)=>styles,hairlineWidth:1}};
require.cache[nativePath]=mockModule;
const {RequestSections,ReportCards,MessageByline}=require("../src/TicketInsightCards") as typeof import("../src/TicketInsightCards");
const render=(insights:Partial<Insights>)=>renderToStaticMarkup(React.createElement(RequestSections,{insights:{rating:undefined,agent:undefined,wa:undefined,...insights},email:null}));

test("ticket sections follow status and channels, and re-read on each refresh",async()=>{
  const paths:string[]=[];
  const read=async<T>(path:string)=>{paths.push(path);return {} as T;};
  const ticket={id:"r",status:"open",messages:[]} as unknown as TicketDetail;
  await loadInsights(read,ticket);
  assert.deepEqual(paths,[]);
  const resolved={...ticket,status:"resolved",messages:[{channel:"whatsapp"},{channel:"ai_agent"}]} as TicketDetail;
  await loadInsights(read,resolved);
  await loadInsights(read,resolved);
  const expected=["tickets/r/rating","tickets/r/ai-agent","tickets/r/whatsapp"];
  assert.deepEqual(paths,[...expected,...expected]);
});
test("message attribution recognizes AI and WhatsApp even without a customer name",()=>{
  assert.deepEqual(byline({channel:"ai_agent",author_type:"system",author_name:null},null),{ai:true,author:"AI agent",channel:null});
  assert.deepEqual(byline({channel:"whatsapp",author_type:"contact",author_name:null},null),{ai:false,author:"Customer",channel:"on WhatsApp"});
});
test("public AI replies display a badge and internal handovers are private notes",()=>{
  const message={channel:"ai_agent",author_type:"system",author_name:null};
  const renderHeader=(visibility:"public"|"internal")=>renderToStaticMarkup(React.createElement(MessageByline,{message:{...message,visibility},customer:null}));
  assert.match(renderHeader("public"),/>AI</);assert.doesNotMatch(renderHeader("public"),/Private note/);
  assert.match(renderHeader("internal"),/AI agent/);assert.match(renderHeader("internal"),/Private note/);
});
test("rating distinguishes unanswered, absent and a score without a comment",()=>{
  const r={score:null,label:null,comment:null,agent:{id:"a",name:"Tunde"},queue:{id:"q",name:"Payments"}};
  assert.equal(render({rating:{rating:null}}),"");
  assert.match(render({rating:{rating:r}}),/Asked, no answer yet/);
  const rated=render({rating:{rating:{...r,score:5,label:"Great"}}});
  assert.match(rated,/5\/5 · Great/);assert.match(rated,/Counts for Tunde in Payments/);
});
test("AI handover displays reason and source title",()=>{
  const output=render({agent:{handed_over_at:null,turns:[{status:"handed_over",reason:"Refund needs a person",finished_at:null,reply_message_id:null,sources:[{title:"Refund policy",url:"https://example.com/refunds"}]}]}});
  for(const value of ["Handed to the team","Refund needs a person","Based on","Refund policy"])assert.ok(output.includes(value));
});
test("WhatsApp covers the delivery window, fallback and latest template failure",()=>{
  const wa={whatsapp:true,connected:true,window_open:false,window_ends_at:null,template_set:false,phone:"+123456",replies:[{message_id:"m",kind:"template",status:"failed",updated_at:"",error:"Rejected"}]} as const;
  const value={...wa,replies:[...wa.replies]};
  const output=render({wa:value});
  for(const part of ["+123456","No email address","Not delivered (as the template)","Rejected"])assert.ok(output.includes(part));
  assert.match(windowHint({...value,window_open:true},null),/as written/);
  assert.match(windowHint({...value,template_set:true},null),/approved template/);
  assert.match(windowHint({...value,connected:false},"a@example.com"),/disconnected.*a@example.com/);
});
test("reports distinguish zero percent from missing ratings and hide unused AI",()=>{
  const html=renderToStaticMarkup(React.createElement(ReportCards,{open:()=>{},report:{
    satisfaction:{score:0,previous_score:20,response_rate:0,average:null,recent:[]},
    ai_agent:{requests:0,handed_over:0,resolution_rate:null,rating_score:null}
  }}));
  assert.match(html,/0% Good or Great/);assert.match(html,/-20 percentage points/);assert.doesNotMatch(html,/AI agent/);
});
