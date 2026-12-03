import React,{useEffect,useRef,useState} from "react";
import {Text,TextInput,View} from "react-native";
import {request,ApiError} from "./agentApi";
import {Action,SubmitAction,ui} from "./WorkspaceFeeds";

export function PasswordChange({origin,expire}:{origin:string;expire:()=>void}){
  const [needs,setNeeds]=useState<boolean>(),[current,setCurrent]=useState(""),[next,setNext]=useState(""),[again,setAgain]=useState("");
  const [show,showPasswords]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[revision,refresh]=useState(0);
  const lifetime=useRef<AbortController|null>(null),saving=useRef(false),expired=useRef(expire);expired.current=expire;
  function failed(e:unknown){
    if(e instanceof ApiError&&e.status===401){expired.current();return;}
    if(e instanceof ApiError&&e.code==="current_password_needed")setNeeds(true);
    setMessage(e instanceof Error?e.message:"Could not reach the workspace.");
  }
  useEffect(()=>{
    const c=new AbortController();lifetime.current=c;
    request<{needs_current:boolean}>(origin,"staff/password",c.signal).then(r=>{if(r&&!c.signal.aborted)setNeeds(r.needs_current);}).catch(e=>{if(!c.signal.aborted)failed(e);});
    return ()=>c.abort();
  },[origin,revision]);
  async function save(){
    const signal=lifetime.current?.signal;
    if(!signal||saving.current||needs===undefined)return;
    saving.current=true;setBusy(true);setMessage("");
    try{
      await request(origin,"staff/password",signal,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({new_password:next,...(needs?{current_password:current}:{})})});
      if(!signal.aborted){setCurrent("");setNext("");setAgain("");showPasswords(false);setNeeds(true);setMessage("Password changed. Your other sessions have been signed out.");}
    }catch(e){if(!signal.aborted)failed(e);}
    finally{saving.current=false;if(!signal.aborted)setBusy(false);}
  }
  function field(label:string,value:string,change:(s:string)=>void,currentField=false){
    return <View style={{gap:6}}><Text style={ui.meta}>{label}</Text><TextInput style={ui.field} accessibilityLabel={label} placeholder={label} value={value} onChangeText={change} autoCorrect={false} autoCapitalize="none"
      autoComplete={currentField?"current-password":"new-password"} maxLength={currentField?500:200} secureTextEntry={!show} editable={!busy}/></View>;
  }
  return <View style={ui.section}>
    {needs===undefined?<Action label="Check password requirements" press={()=>refresh(n=>n+1)}/>:<>
      {needs&&field("Current password",current,setCurrent,true)}{field("New password",next,setNext)}{field("Confirm new password",again,setAgain)}
      <Action label={show?"Hide passwords":"Show passwords"} press={()=>showPasswords(!show)}/>
      <Text style={ui.meta}>Use at least 10 characters. Changing your password signs you out on other devices.</Text>
      {again.length>0&&again!==next&&<Text style={ui.meta}>The passwords differ.</Text>}
      <SubmitAction label="Change password" disabled={busy||next.length<10||next!==again||(needs&&!current)} press={()=>void save()}/>
    </>}
    {!!message&&<Text accessibilityLiveRegion="polite" style={ui.copy}>{message}</Text>}
  </View>;
}
