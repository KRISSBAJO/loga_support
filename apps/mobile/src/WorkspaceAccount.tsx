import { Brand } from "./Brand";
import React, { useEffect, useRef, useState } from "react";
import { Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { AuthButton, Register, auth, validEmail } from "./Registration";
import { PageHeading, styles as editorial } from "./Editorial";

import { ApiError, request, type Directory, type Profile, type Workspace } from "./agentApi";
import { LiveDesk } from "./LiveDesk";
function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[s.button, disabled && { opacity: 0.5 }]}><Text>{label}</Text></Pressable>;
}

export function WorkspaceAccount({ origin }: { origin: string }) {
  const [profile, setProfile] = useState<Profile>();
  const [directory, setDirectory] = useState<Directory>();
  const [choices, setChoices] = useState<Workspace[]>([]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [stage, setStage] = useState<"email"|"password"|"register"|"link">("email");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const controller = useRef<AbortController | null>(null);

  async function run(work: (signal: AbortSignal) => Promise<void>, ignoreUnauthorized = false) {
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setBusy(true);
    setError("");
    try { await work(pending.signal); }
    catch (reason) {
      if (pending.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 401) {
        setProfile(undefined);
        setDirectory(undefined);
        setChoices([]);
        if (ignoreUnauthorized) return;
      }
      setError(reason instanceof Error ? reason.message : "Unable to reach the workspace.");
    } finally {
      if (controller.current === pending) { controller.current = null; setBusy(false); }
    }
  }

  async function identify(signal: AbortSignal) {
    const me = await request<Profile>(origin, "staff/me", signal);
    if (!me) throw new Error("The server returned an empty profile.");
    if (!signal.aborted) setProfile(me);
  }
  useEffect(() => {
    void run(identify, true);
    return () => { controller.current?.abort(); controller.current = null; };
  }, [origin]);

  function signIn(workspace?: string) {
    void run(async signal => {
      let token = "";
      if (stage === "link") {
        try {
          const url = new URL(link.trim());
          if (url.pathname === "/sign-in") token = new URLSearchParams(url.hash.slice(1)).get("token") ?? "";
        } catch {}
        if (!token) throw new Error("Paste the complete sign-in link from your email.");
      }
      const result = await request<{ workspaces: Workspace[] } | undefined>(origin, token ? "staff/sessions/link" : "staff/sessions", signal, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(token ? {token,workspace} : { email: email.trim(), password, workspace }),
      });
      if (signal.aborted) return;
      if (result) { setChoices(result.workspaces); return; }
      setPassword(""); setLink(""); setStage("email"); setChoices([]); await identify(signal);
    });
  }

  if (!profile && stage === "register") return <Register origin={origin} back={()=>setStage("email")}/>;
  const panel = <View style={profile ? s.page : auth.panel}>
    {!profile && <Brand />}
    {profile ? <PageHeading title="Account" detail="Live workspace"/> : <Text accessibilityRole="header" style={auth.title}>{choices.length ? "Choose your workspace" : stage==="email" ? "Sign in to LogaSupport" : stage==="link" ? "Check your email" : "Enter your password"}</Text>}
    {profile ? <>
      <View style={editorial.group}><Text style={editorial.light}>{profile.workspace.name}</Text><Text style={editorial.lead}>{profile.display_name}</Text></View>
      <Text>{profile.role_name} · {profile.desk} desk</Text>
      <Button label={directory ? "Refresh directory" : "People and teams"} disabled={busy} onPress={() => void run(async signal => {
        setDirectory(undefined);
        const data = await request<Directory>(origin, "agent/directory", signal, { headers: { "x-desk": profile.desk } });
        if (!signal.aborted) setDirectory(data);
      })}/>
      {directory && <><Text style={editorial.eyebrow}>PEOPLE</Text>{directory.people.map(person => <View key={person.id}><Text>{person.display_name}</Text>{!!person.responsibilities && <Text style={editorial.detail}>{person.responsibilities}</Text>}</View>)}
      <Text style={editorial.eyebrow}>TEAMS</Text>{directory.teams.map(team => <View key={team.id}><Text>{team.name}</Text>{team.lead_name && <Text style={editorial.detail}>Lead · {team.lead_name}</Text>}</View>)}</>}
      <Button label="Sign out" disabled={busy} onPress={() => void run(async signal => {
        await request(origin, "staff/sessions", signal, { method: "DELETE" });
        if (!signal.aborted) { setDirectory(undefined); setProfile(undefined); setEmail(""); }
      })}/>
    </> : <>
      {stage==="email" && <><Text style={editorial.detail}>Enter the email you use for your workspace.</Text><Text>Work email</Text>
      <TextInput style={s.field} accessibilityLabel="Work email" placeholder="Work email" autoCapitalize="none" keyboardType="email-address" autoComplete="email" editable={!busy} value={email} onChangeText={value => { setEmail(value); setChoices([]); }}/>
      <AuthButton label="Continue" disabled={busy} onPress={()=>{if(!validEmail(email)) return setError("Enter a valid work email.");setError("");setStage("password");}}/>
      <AuthButton secondary label="Use single sign-on in browser" disabled={busy} onPress={()=>void run(async()=>{if(!validEmail(email)) throw new Error("Enter your work email first.");const base=origin || (typeof location!=="undefined"?location.origin:"");await Linking.openURL(base+"/v1/staff/sso/start?email="+encodeURIComponent(email.trim()));})}/>
      <AuthButton secondary label="Create a workspace" disabled={busy} onPress={()=>{setError("");setStage("register");}}/></>}
      {stage==="password" && !choices.length && <><Text>{email.trim()}</Text><Text>Password</Text><TextInput style={auth.field} accessibilityLabel="Password" secureTextEntry autoComplete="current-password" editable={!busy} value={password} onChangeText={setPassword}/>
      <AuthButton label="Sign in" disabled={busy||!password} onPress={()=>signIn()}/>
      <AuthButton secondary label="Email me a sign-in link" disabled={busy} onPress={()=>void run(async signal=>{await request(origin,"staff/sign-in-link",signal,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:email.trim()})}); if(!signal.aborted){setPassword("");setStage("link");}})}/></>}
      {stage==="link" && !choices.length && <><Text>If your account exists, copy the unopened sign-in link from your email and paste it here. It expires in 15 minutes.</Text>
      <TextInput accessibilityLabel="Sign-in link" secureTextEntry autoCapitalize="none" autoCorrect={false} style={auth.field} value={link} onChangeText={setLink} editable={!busy}/>
      <AuthButton label="Sign in with link" disabled={busy||!link.trim()} onPress={()=>signIn()}/></>}
      {choices.length ? <><Text>Choose your workspace</Text>{choices.map(choice => <Button key={choice.slug} label={choice.name} disabled={busy} onPress={() => signIn(choice.slug)}/>)}</> :
        null}
      {stage!=="email" && <AuthButton secondary label="Back to sign in" disabled={busy} onPress={()=>{setStage("email");setError("");setPassword("");setLink("");setChoices([]);}}/>}
    </>}
    {busy && <Text style={editorial.detail}>Connecting…</Text>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </View>;
  return profile ? <LiveDesk key={profile.membership_id} origin={origin} profile={profile} expire={() => { setDirectory(undefined); setProfile(undefined); setChoices([]); }} account={panel}/> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={auth.container}>{panel}</ScrollView>;
}

const s = StyleSheet.create({
  page: { gap: 16 }, field: { minHeight: 46, padding: 12, backgroundColor: "#FFFEFC", borderColor: "#CFC4CD", borderWidth: 1, borderRadius: 12 },
  button: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 18, borderRadius: 14, backgroundColor: "#EADDF4" },
  error: { color: "#812C36" },
});
