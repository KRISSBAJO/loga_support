import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {callLine,customerProfile,destination,type Call,type ReplyBy} from "../src/customerChannels";
import {byline} from "../src/requestInsights";

function mock(path:string,exports:object){
  const id=require.resolve(path),mod=new (require("node:module").Module)(id);
  mod.exports=exports;require.cache[id]=mod;
}
const host=(props:{children?:React.ReactNode})=>React.createElement("div",null,props.children);
const button=(p:{label:string})=>React.createElement("button",null,p.label);
mock("react-native",{Text:host,View:host});
mock("../src/WorkspaceFeeds",{Action:button,SubmitAction:button,ui:{}});
const {CustomerContact,PhoneCalls,ReplyChoice}=require("../src/CustomerContact") as typeof import("../src/CustomerContact");
const props={open:()=>{},run:()=>{},busy:false,writable:true};
const message={author_type:"contact",author_name:null};
test("channel bylines distinguish inbound messages from staff notes and handle future channels",()=>{
  for(const [channel,label] of Object.entries({sms:"by SMS",phone:"phone",instagram:"on Instagram",messenger:"on Messenger",telegram:"on Telegram",email:"by email",whatsapp:"on WhatsApp",unknown:null})){
    assert.equal(byline({...message,channel},null).channel,label);
    assert.equal(byline({...message,author_type:"staff",channel},null).channel,null);
  }
});
const route:ReplyBy={next:"sms",reply_by:null,note:null,email:null,phone:"+15550001234",options:["email","sms"],can_choose:true};
test("composer respects automatic fallback and channel selection permission",()=>{
  assert.equal(destination(route).label,"Send on SMS");
  assert.equal(destination({...route,next:"help_center"}).detail,"Visible in the help center only");
  const show=(writable:boolean)=>renderToStaticMarkup(React.createElement(ReplyChoice,{...props,id:"r",routing:route,writable,onChange:()=>{}}));
  assert.match(show(true),/Reply on SMS/);assert.equal(show(false),"");
});
test("customer follows merged identity; profile renders accounts, requests and matches without email",async()=>{
  const person={id:"b",name:null,email:null,phone:"+15550001234",channels:["telegram"],requests:2,employee:false,accounts:[{channel:"telegram",handle:"@demo"}],recent_requests:[{id:"r",reference:"R1",subject:"Refund"}],possible_matches:[{id:"c",name:"Sam",email:null,phone:null,requests:1,channels:[],reason:"name"}]};
  const paths:string[]=[];
  const result=await customerProfile(async<T>(path:string)=>{paths.push(path);return (path.endsWith("/a")?{merged_into_id:"b"}:person) as T;},"a");
  assert.deepEqual(paths,["customers/a","customers/b"]);
  const render=(manage:boolean)=>renderToStaticMarkup(React.createElement(CustomerContact,{...props,desk:"customer",manage,person:result}));
  assert.match(render(true),/Review merge/);assert.match(render(true),/Refund/);assert.match(render(true),/@demo/);assert.match(render(true),/Has written by/);assert.doesNotMatch(render(false),/Review merge|Edit contact details/);
});
test("call history formats voicemail, shows eligibility reason and guards callback",()=>{
  const call:Call={id:"c",direction:"in",status:"voicemail",who:null,created_at:"2026-12-03T09:00:00Z",duration_seconds:null,recording_seconds:42,has_recording:true};
  const render=(can_call:boolean,writable:boolean)=>renderToStaticMarkup(React.createElement(PhoneCalls,{...props,id:"t",origin:"https://example.com",writable,value:{calls:[call],can_call,why_not:"Confirm your phone number"}}));
  assert.match(render(false,true),/Missed call, voicemail \(0:42\)/);
  assert.match(render(false,true),/Open voicemail in browser/);assert.match(render(false,true),/Confirm your phone number/);
  assert.match(render(true,true),/Call the customer/);assert.doesNotMatch(render(true,false),/Call the customer/);
  assert.equal(callLine({...call,direction:"out",status:"answered",who:"Tunde",duration_seconds:60}),"Tunde called them back (1:00)");
});
