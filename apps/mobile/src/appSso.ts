import * as Crypto from "expo-crypto";
import * as Browser from "expo-web-browser";
import {request} from "./agentApi";

export async function appSso(origin:string,workspace:string,signal:AbortSignal) {
  const bytes=await Crypto.getRandomBytesAsync(32);
  const verifier=Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
  const digest=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,verifier,{encoding:Crypto.CryptoEncoding.BASE64});
  const challenge=digest.replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
  const redirect="logarelay://sso";
  const params=new URLSearchParams({workspace,app_return:redirect,app_challenge:challenge});
  const result=await Browser.openAuthSessionAsync(origin+"/v1/staff/sso/start?"+params,redirect);
  if(signal.aborted || result.type!=="success") return;
  const url=new URL(result.url);
  const code=url.searchParams.get("code");
  if(url.protocol!=="logarelay:" || url.host!=="sso" || url.username || url.password || url.pathname || url.searchParams.has("error") || !code)
    throw new Error("Single sign-on did not complete. Start again.");
  const session=await request<{token:string}>(origin,"staff/app-sessions/sso",signal,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({code,verifier})
  });
  if(!session?.token) throw new Error("The workspace did not issue an app session.");
  return session.token;
}
