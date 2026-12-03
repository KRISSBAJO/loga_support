import {RelayLoading} from "./RelayLoading";
import React, { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Brand } from "./Brand";
import { request } from "./agentApi";

type Options = { form_token: string; terms_url: string | null; privacy_url: string | null };
const sizes = ["1-9", "10-49", "50-99", "100-249", "250-499", "500-999", "1000-4999", "5000+"];
const titles = ["What's your work email?", "What's your name?", "What is your company called?", "How large is your company?", "Who will you support?", "Review your workspace"];
export function AuthButton({ label, onPress, disabled, secondary, pending }: { label: string; onPress: () => void; disabled?: boolean; secondary?: boolean; pending?:string }) {
  return <Pressable accessibilityRole="button" accessibilityState={{disabled:!!disabled}} disabled={disabled} onPress={onPress} style={[auth.button,secondary && auth.secondary,disabled && {opacity:.5}]}>{pending?<RelayLoading size="inline" inverse={!secondary} label={pending}/>:<Text style={[auth.label,secondary && auth.secondaryLabel]}>{label}</Text>}</Pressable>;
}
export const validEmail = (email:string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
export function Register({origin,back}:{origin:string;back:()=>void}) {
  const [step,go]=useState(0), [email,setEmail]=useState(""), [first,setFirst]=useState(""), [last,setLast]=useState(""), [company,setCompany]=useState(""), [size,setSize]=useState(""), [use,setUse]=useState(""), [terms,setTerms]=useState(false);
  const [options,setOptions]=useState<Options>(),[error,setError]=useState(""),[busy,setBusy]=useState(false),[attempt,retry]=useState(0),[resent,setResent]=useState(false);
  useEffect(()=>{const c=new AbortController(); setError(""); request<Options>(origin,"signup/options",c.signal).then(o=>{if(!c.signal.aborted)setOptions(o)}).catch(()=>{if(!c.signal.aborted)setError("Could not load registration. Check your connection and retry.")});return ()=>c.abort()},[origin,attempt]);
  async function submit(resend=false){
    setBusy(true);setError("");
    try {await request(origin,resend?"signup/resend":"signup",new AbortController().signal,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(resend?{email:email.trim()}:{email:email.trim(),first_name:first.trim(),last_name:last.trim(),company_name:company.trim(),company_size:size,use_case:use,accept_terms:terms,form_token:options?.form_token})});go(6);setResent(resend);}
    catch(e){setError(e instanceof Error?e.message:"Please try again.");}finally{setBusy(false);}
  }
  const ready=[validEmail(email),!!(first.trim()&&last.trim()),!!company.trim(),!!size,!!use,!!options&&(!options.terms_url||terms)][step];
  const field=(label:string,value:string,change:(s:string)=>void,isEmail=false)=><View key={label}><Text>{label}</Text><TextInput accessibilityLabel={label} style={auth.field} value={value} onChangeText={change} keyboardType={isEmail?"email-address":"default"} autoCapitalize={isEmail?"none":"words"}/></View>;
  function choices(values:string[],selected:string,choose:(value:string)=>void,label:string) {
    return <View accessibilityRole="radiogroup" accessibilityLabel={label} style={auth.choices}>
      {values.map(value=><Pressable key={value} accessibilityRole="radio" accessibilityState={{checked:value===selected}}
        onPress={()=>choose(value)} style={[auth.choice,value===selected&&auth.chosen]}>
        <Text style={auth.secondaryLabel}>{value==="both"?"Both":value.charAt(0).toUpperCase()+value.slice(1)}</Text>
      </Pressable>)}
    </View>;
  }
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={auth.container}><View style={auth.panel}><Brand/>
    {step<6&&<Text>Step {step+1} of 6</Text>}<Text accessibilityRole="header" style={auth.title}>{titles[step]??"Check your email"}</Text>
    {step===0&&field("Work email",email,setEmail,true)}
    {step===1&&<>{field("First name",first,setFirst)}{field("Last name",last,setLast)}</>}
    {step===2&&field("Company name",company,setCompany)}
    {step===3&&choices(sizes,size,setSize,"Company size")}
    {step===4&&choices(["customers","employees","both"],use,setUse,"Support audience")}
    {step===5&&<><Text>{first} {last} · {email}</Text><Text>{company} · {size} people · {use}</Text>{options?.terms_url&&<><AuthButton secondary label="Read terms" onPress={()=>void Linking.openURL(options.terms_url!).catch(()=>setError("Unable to open terms."))}/><AuthButton label={terms?"Terms accepted":"Accept terms"} secondary={!terms} onPress={()=>setTerms(!terms)}/></>}{options?.privacy_url&&<AuthButton secondary label="Privacy policy" onPress={()=>void Linking.openURL(options.privacy_url!).catch(()=>setError("Unable to open privacy policy."))}/>}</>}
    {step===5 && !options && !error && <RelayLoading/>}
    {step===6?<><Text>Open the verification email for {email} to finish creating your workspace, then sign in here.</Text><AuthButton pending={busy?"Requesting email":undefined} secondary label={resent?"Email requested again":"Resend verification email"} disabled={busy||resent} onPress={()=>void submit(true)}/></>:<AuthButton pending={busy?"Creating workspace":undefined} label={step===5?"Create workspace":"Continue"} disabled={busy||!ready} onPress={()=>step===5?void submit():go(step+1)}/>}
    {!!error&&<Text accessibilityRole="alert">{error}</Text>}{!options&&!!error&&<AuthButton label="Retry registration" onPress={()=>retry(attempt+1)}/>}
    <AuthButton secondary disabled={busy} label={step===0||step===6?"Back to sign in":"Back"} onPress={()=>step===0||step===6?back():go(step-1)}/>
  </View></ScrollView>
}
export const auth=StyleSheet.create({container:{flexGrow:1,backgroundColor:"white",padding:24,alignItems:"center"},panel:{width:"100%",maxWidth:448,gap:18,paddingVertical:32},title:{fontSize:30,fontWeight:"700",color:"#17141B"},button:{backgroundColor:"#29252D",borderRadius:15,padding:14,minHeight:48,alignItems:"center"},label:{fontWeight:"600",fontSize:16,color:"white"},secondaryLabel:{color:"#302A35"},choices:{flexDirection:"row",flexWrap:"wrap",gap:8},choice:{minHeight:44,minWidth:76,paddingHorizontal:16,justifyContent:"center",alignItems:"center",borderWidth:1,borderColor:"#D9D5DC",borderRadius:15},chosen:{backgroundColor:"#EFEBF6",borderColor:"#795D92"},secondary:{backgroundColor:"#F6F3F8"},field:{marginTop:6,minHeight:48,borderWidth:1,borderColor:"#817888",borderRadius:8,paddingHorizontal:12,color:"#151218",backgroundColor:"white"}});
