import {RelayLoading} from "./RelayLoading";
import React,{useEffect,useRef,useState} from "react";
import {Linking,Platform,Text} from "react-native";
import {request} from "./agentApi";
import {Sheet} from "./FeedChrome";
import {CalendarButton} from "./CalendarButton";

export function CalendarSubscription({origin}:{origin:string}) {
  const [visible,show]=useState(false),[enabled,setEnabled]=useState<boolean>();
  const [url,setUrl]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
  const pending=useRef<AbortController|null>(null);
  useEffect(()=>()=>pending.current?.abort(),[]);
  async function run(work:(signal:AbortSignal)=>Promise<void>) {
    if(pending.current)return;
    const controller=new AbortController();
    pending.current=controller;setBusy(true);setError("");
    try {await work(controller.signal);}
    catch {if(!controller.signal.aborted)setError("Could not complete the calendar request. Try again.");}
    finally {pending.current=null;if(!controller.signal.aborted)setBusy(false);}
  }
  function check(){
    show(true);setEnabled(undefined);
    void run(async signal=>{
      const state=await request<{enabled:boolean}>(origin,"staff/calendar-feed",signal);
      if(!state)throw Error();
      if(!signal.aborted){setEnabled(state.enabled);if(!state.enabled)setUrl("");}
    });
  }
  function create(){
    void run(async signal=>{
      setEnabled(undefined);
      const feed=await request<{url:string}>(origin,"staff/calendar-feed",signal,{method:"POST"});
      if(!feed || !feed.url.startsWith("https://"))throw Error();
      if(!signal.aborted){setEnabled(true);setUrl(feed.url);}
    });
  }
  if(Platform.OS!=="ios")return null;
  return <><CalendarButton label="Subscribe in Apple Calendar" press={check}/>
    <Sheet title="Calendar subscription" visible={visible} close={()=>{if(!busy)show(false);}}>
      <Text>Your on-call shifts and reminders appear in Apple Calendar.</Text>
      {busy && <RelayLoading size="inline" label="Checking subscription"/>}
      {enabled===true && !url && <Text>A private feed already exists. Replacing its address disconnects every calendar using the old one.</Text>}
      {!!error && <Text accessibilityRole="alert">{error}</Text>}
      {!busy && (enabled===undefined?<CalendarButton label="Check subscription" press={check}/>:
        url?<CalendarButton label="Open in Apple Calendar" press={()=>void run(()=>Linking.openURL(url.replace(/^https:/,"webcal:")))}/>:
        <CalendarButton label={enabled?"Replace existing feed address":"Create my private feed"} press={create}/>)}
    </Sheet></>;
}
