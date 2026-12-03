import {nativeSession,sessionToken,forgetToken} from "./sessionTransport";
import {useEffect} from "react";
import {AppState} from "react-native";
import {fetch as streamFetch} from "expo/fetch";

// Events only invalidate a screen. All visible content still comes from authenticated reads.
export function useWorkspaceStream(origin:string, desk:string, update:(event:string)=>void) {
  useEffect(()=>{
    let disposed=false, current:AbortController|undefined;
    let retry:ReturnType<typeof setTimeout>|undefined, batch:ReturnType<typeof setTimeout>|undefined;
    const events=new Set<string>();
    function enqueue(name:string) {
      events.add(name);
      if(!batch) batch=setTimeout(()=>{batch=undefined;for(const e of events)update(e);events.clear();},250);
    }
    async function connect(){
      if(disposed||current||AppState.currentState==="background"||AppState.currentState==="inactive")return;
      const ctrl=new AbortController();current=ctrl;
      try{
        const token=await sessionToken(origin);
        const headers:Record<string,string>={Accept:"text/event-stream"};
        if(token) headers.Authorization="Bearer "+token;
        const res=await streamFetch(origin+"/v1/agent/stream?desk="+encodeURIComponent(desk),{credentials:nativeSession?"omit":"include",headers,signal:ctrl.signal});
        if(res.status===401 && token && !ctrl.signal.aborted) await forgetToken(origin,token);
        if(!res.ok||!res.body||!res.headers.get("content-type")?.includes("text/event-stream"))return;
        const reader=res.body.getReader(), decoder=new TextDecoder();
        let buffer="";
        for(;;){
          const chunk=await reader.read();
          if(chunk.done||ctrl.signal.aborted)break;
          buffer+=decoder.decode(chunk.value,{stream:true});
          const lines=buffer.split("\n");buffer=lines.pop()??"";
          for(const line of lines)if(line.startsWith("event:"))enqueue(line.slice(6).trim());
        }
      }catch{/* Polling remains active while the stream reconnects. */}
      finally {
        if(current===ctrl)current=undefined;
        if(!disposed&&!ctrl.signal.aborted)retry=setTimeout(connect,6000);
      }
    }
    function stop(){clearTimeout(retry);clearTimeout(batch);batch=undefined;events.clear();current?.abort();current=undefined;}
    void connect();
    const sub=AppState.addEventListener("change",state=>{stop();if(state==="active")void connect();});
    return ()=>{disposed=true;stop();sub.remove();};
  },[origin,desk,update]);
}
