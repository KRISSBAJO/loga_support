import { PhoneNotificationSetting } from "./PhoneNotificationSetting";
import { disablePush } from "./mobilePush";
import * as Updates from "expo-updates";
import { Brand } from "./Brand";
import React, { useEffect, useRef, useState } from "react";
import { BackHandler, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { AuthButton, Register, auth, validEmail } from "./Registration";
import { serif, styles as editorial } from "./Editorial";

import { ApiError, request, type Directory, type Profile, type Workspace } from "./agentApi";
import { LiveDesk } from "./LiveDesk";
function Button({ label, onPress, disabled }: { label: string; onPress: () => void; disabled: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[s.button, disabled && { opacity: 0.5 }]}><Text>{label}</Text></Pressable>;
}

function AppUpdateButton() {
  const { isUpdatePending } = Updates.useUpdates();
  const [status, setStatus] = useState("");
  const [working, setWorking] = useState(false);
  const locked = useRef(false);

  async function update() {
    if (locked.current) return;
    locked.current = true;
    setWorking(true);
    try {
      if (isUpdatePending) {
        setStatus("Restarting…");
        await Updates.reloadAsync();
        return;
      }
      setStatus("Checking for updates…");
      const check = await Updates.checkForUpdateAsync();
      if (!check.isAvailable && !check.isRollBackToEmbedded) {
        setStatus("Your app is up to date.");
        return;
      }
      setStatus("Downloading update…");
      const result = await Updates.fetchUpdateAsync();
      setStatus(result.isNew || result.isRollBackToEmbedded ? "Update ready." : "Your app is up to date.");
    } catch {
      setStatus(isUpdatePending ? "Restart failed. Try again." : "Couldn’t check or download the update. Try again.");
    } finally {
      locked.current = false;
      setWorking(false);
    }
  }

  return <View style={s.actionArea}>
    <Pressable accessibilityRole="button" disabled={working} onPress={update} style={[s.primaryAction, working && s.pressed]}>
      <Text style={s.primaryLabel}>{isUpdatePending ? "Restart to apply update" : "Check for app update"}</Text>
    </Pressable>
    {!!status && <Text accessibilityLiveRegion="polite" style={s.meta}>{status}</Text>}
  </View>;
}

type AccountSection = "Profile" | "People" | "Teams" | "Phone notifications" | "App updates" | "Sign out";

function AccountPages({ profile, directory, busy, load, signOut, origin }: {
  profile: Profile; directory?: Directory; busy: boolean; load: () => void; signOut: () => void; origin:string;
}) {
  const [section, setSection] = useState<AccountSection>();
  const [entry, setEntry] = useState<{ name: string; detail: string }>();
  function back() {
    if (entry) setEntry(undefined);
    else setSection(undefined);
  }
  useEffect(() => {
    if (!section) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => sub.remove();
  }, [section, entry]);

  function row(label: string, press: () => void, key = label) {
    return <Pressable key={key} accessibilityRole="button" accessibilityLabel={label} onPress={press} style={({ pressed }) => [s.menuRow, pressed && s.pressed]}>
      <Text style={s.entryName}>{label}</Text><View accessible={false} style={s.chevron}/>
    </Pressable>;
  }
  if (!section) {
    function show(item: AccountSection) {
      setSection(item);
      if (!directory && (item === "People" || item === "Teams")) load();
    }
    return <>
      <View style={s.overview}>
        <Text accessibilityRole="header" style={s.overviewTitle}>Account</Text>
        <Text accessibilityRole="header" style={s.groupHeading}>Personal</Text>
        {row("My profile", () => show("Profile"))}
        <Text accessibilityRole="header" style={s.groupHeading}>Workspace</Text>
        {row("People", () => show("People"))}
        {row("Teams", () => show("Teams"))}
        <Text accessibilityRole="header" style={s.groupHeading}>This device</Text>
        {Platform.OS !== "web" && row("Phone notifications", () => show("Phone notifications"))}
        {Updates.isEnabled && row("App updates", () => show("App updates"))}
        {row("Sign out", () => show("Sign out"))}
      </View>
    </>;
  }
  const detailRow = (label: string, value: string) => <View style={s.detailRow}>
    <Text style={s.detailLabel}>{label}</Text>
    <Text style={s.detailValue}>{value}</Text>
  </View>;
  const isDirectory = section === "People" || section === "Teams";
  return <View style={s.overview}>
    <View style={s.toolbar}>
      <Pressable accessibilityRole="button" accessibilityLabel={"Back to " + (entry ? section : "Account")} onPress={back} style={s.backAction}>
        <View style={[s.chevron, s.backChevron]}/><Text style={s.linkText}>{entry ? section : "Account"}</Text>
      </Pressable>
      {!entry && isDirectory && <Pressable accessibilityRole="button" disabled={busy} onPress={load} style={s.change}>
        <Text style={s.linkText}>{busy ? "Loading…" : "Refresh"}</Text>
      </Pressable>}
    </View>
    <Text accessibilityRole="header" style={s.detailTitle}>{entry?.name ?? (section === "Profile" ? profile.display_name : section)}</Text>
    {entry ? <>
      <Text style={s.groupHeading}>{section === "People" ? "Person details" : "Team details"}</Text>
      {detailRow(section === "People" ? "Responsibilities" : "Team lead", entry.detail)}
      {detailRow("Workspace", profile.workspace.name)}
    </> : <>
      {section === "Profile" && <>
        <Text style={s.groupHeading}>Workspace profile</Text>
        {detailRow("Workspace", profile.workspace.name)}
        {detailRow("Role", profile.role_name)}
        {detailRow("Desk", profile.desk)}
      </>}
      {isDirectory && <>
        <Text style={s.groupHeading}>{profile.workspace.name}</Text>
        {directory && (section === "People"
          ? directory.people.map(person => row(person.display_name, () => setEntry({name: person.display_name, detail: person.responsibilities || "None listed"}), person.id))
          : directory.teams.map(team => row(team.name, () => setEntry({name: team.name, detail: team.lead_name || "Unassigned"}), team.id)))}
        {directory && !(section === "People" ? directory.people : directory.teams).length &&
          <Text style={s.bodyCopy}>No {section.toLowerCase()} listed in this workspace.</Text>}
      </>}
      {section === "Phone notifications" && <PhoneNotificationSetting origin={origin} profile={profile}/>}
      {section === "App updates" && <>
        <Text style={s.groupHeading}>Installed app</Text>
        {detailRow("Application", "LogaRelay")}
        {Updates.channel && detailRow("Update channel", Updates.channel)}
        <AppUpdateButton/>
      </>}
      {section === "Sign out" && <>
        <Text style={s.groupHeading}>Current session</Text>
        {detailRow("Signed in as", profile.display_name)}
        {detailRow("Workspace", profile.workspace.name)}
        <View style={s.actionArea}>
          <Text style={s.meta}>Sign out on this device?</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={signOut} style={s.primaryAction}>
            <Text style={s.primaryLabel}>Sign out</Text>
          </Pressable>
        </View>
      </>}
    </>}
  </View>;
}

export function WorkspaceAccount({ origin }: { origin: string }) {
  const [profile, setProfile] = useState<Profile>();
  const [directory, setDirectory] = useState<Directory>();
  const [choices, setChoices] = useState<Workspace[]>([]);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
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

  function changeEmail() {
    setVisible(false);
    setStage("email"); setError(""); setPassword(""); setLink(""); setChoices([]);
  }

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
      setVisible(false); setPassword(""); setLink(""); setStage("email"); setChoices([]); await identify(signal);
    });
  }

  if (!profile && stage === "register") return <Register origin={origin} back={()=>setStage("email")}/>;
  const panel = <View style={profile ? s.page : auth.panel}>
    {!profile && <Brand />}
    {!profile && <Text accessibilityRole="header" style={auth.title}>{choices.length ? "Choose your workspace" : stage==="email" ? "Sign in to LogaRelay" : stage==="link" ? "Check your email" : "Enter your password"}</Text>}
    {profile ? <AccountPages origin={origin} profile={profile} directory={directory} busy={busy}
      load={() => void run(async signal => {
        const data = await request<Directory>(origin, "agent/directory", signal, { headers: { "x-desk": profile.desk } });
        if (!signal.aborted) setDirectory(data);
      })}
      signOut={() => void run(async signal => {
        await disablePush(origin,profile.membership_id,signal,true);
        await request(origin, "staff/sessions", signal, { method: "DELETE" });
        if (!signal.aborted) { setDirectory(undefined); setProfile(undefined); setEmail(""); }
      })}/> : <>
      {stage==="email" && <><Text style={editorial.detail}>Enter the email you use for your workspace.</Text><Text>Work email</Text>
      <TextInput style={s.field} accessibilityLabel="Work email" placeholder="Work email" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" editable={!busy} value={email} onChangeText={value => { setEmail(value); setChoices([]); }}/>
      <AuthButton label="Continue" disabled={busy} onPress={()=>{if(!validEmail(email)) return setError("Enter a valid work email.");setError("");setStage("password");}}/>
      <AuthButton secondary label="Use single sign-on in browser" disabled={busy} onPress={()=>void run(async()=>{if(!validEmail(email)) throw new Error("Enter your work email first.");const base=origin || (typeof location!=="undefined"?location.origin:"");await Linking.openURL(base+"/v1/staff/sso/start?email="+encodeURIComponent(email.trim()));})}/>
      <AuthButton secondary label="Create a workspace" disabled={busy} onPress={()=>{setError("");setStage("register");}}/></>}
      {stage==="password" && !choices.length && <><View style={s.identity}><Text style={s.address}>{email.trim()}</Text><Pressable accessibilityRole="button" accessibilityLabel="Change email address" disabled={busy} onPress={changeEmail} style={s.change}><Text style={s.linkText}>Change</Text></Pressable></View><View style={{gap: 4}}><Text>Password</Text><View style={{justifyContent:"center"}}><TextInput style={[auth.field,{paddingRight:52}]} accessibilityLabel="Password" secureTextEntry={!visible} autoCapitalize="none" autoCorrect={false} autoComplete="current-password" editable={!busy} value={password} onChangeText={setPassword} onSubmitEditing={()=>{if(password && !busy) signIn();}} returnKeyType="go"/>
        <Pressable accessibilityRole="button" accessibilityLabel={visible ? "Hide password" : "Show password"}
          onPress={()=>setVisible(v=>!v)} style={{position:"absolute",right:2,width:46,height:44,justifyContent:"center",alignItems:"center"}}>
          <View accessible={false} style={{width:22,height:15,borderRadius:10,borderColor:"#785C8E",borderWidth:1.8,alignItems:"center",justifyContent:"center"}}>
            <View style={{width:6,height:6,borderRadius:3,backgroundColor:"#785C8E"}}/>
            {visible && <View style={{position:"absolute",width:25,height:2,backgroundColor:"#785C8E",transform:[{rotate:"45deg"}]}}/>}
          </View>
        </Pressable></View></View>
      <AuthButton label="Sign in" disabled={busy||!password} onPress={()=>signIn()}/>
      <Pressable accessibilityRole="button" style={s.linkAction} disabled={busy} onPress={()=>void run(async signal=>{await request(origin,"staff/sign-in-link",signal,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({email:email.trim()})}); if(!signal.aborted){setVisible(false);setPassword("");setStage("link");}})}><Text style={s.linkText}>Email me a sign-in link</Text></Pressable></>}
      {stage==="link" && !choices.length && <><Text>If your account exists, copy the unopened sign-in link from your email and paste it here. It expires in 15 minutes.</Text>
      <TextInput accessibilityLabel="Sign-in link" secureTextEntry autoCapitalize="none" autoCorrect={false} style={auth.field} value={link} onChangeText={setLink} editable={!busy}/>
      <AuthButton label="Sign in with link" disabled={busy||!link.trim()} onPress={()=>signIn()}/></>}
      {choices.length ? <><Text>Choose your workspace</Text>{choices.map(choice => <Button key={choice.slug} label={choice.name} disabled={busy} onPress={() => signIn(choice.slug)}/>)}</> :
        null}
      {(stage==="link" || choices.length>0) && <AuthButton secondary label="Back to sign in" disabled={busy} onPress={()=>{setStage("email");setError("");setPassword("");setLink("");setChoices([]);}}/>}
    </>}
    {busy && <Text style={editorial.detail}>Connecting…</Text>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </View>;
  return profile ? <LiveDesk key={profile.membership_id} origin={origin} profile={profile} expire={() => { setDirectory(undefined); setProfile(undefined); setChoices([]); }} account={panel}/> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={auth.container}>{panel}</ScrollView>;
}

const s = StyleSheet.create({
  toolbar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18 },
  backAction: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44 },
  backChevron: { transform: [{ rotate: "-135deg" }] },
  detailTitle: { fontFamily: serif, fontSize: 31, letterSpacing: -1, color: "#352836", marginHorizontal: 18, marginTop: 8 },
  detailRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: 8, minHeight: 52, paddingVertical: 15, paddingHorizontal: 18, backgroundColor: "#FFFDFC", borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#E4DFE3" },
  detailLabel: { color: "#695E6A", fontSize: 15 },
  detailValue: { flexGrow: 1, flexShrink: 1, textAlign: "right", color: "#332635", fontSize: 16, fontWeight: "500" },
  bodyCopy: { padding: 18, fontSize: 15, color: "#655C67" },
  actionArea: { padding: 18, gap: 12 },
  primaryAction: { minHeight: 48, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, alignItems: "center", justifyContent: "center", backgroundColor: "#4F3657" },
  primaryLabel: { color: "#FFFDFC", fontSize: 16, fontWeight: "600" },
  overview: { marginHorizontal: -18, backgroundColor: "#F6F2F6" },
  overviewTitle: { fontFamily: serif, fontSize: 31, letterSpacing: -1, color: "#352836", paddingHorizontal: 18, paddingTop: 4 },
  groupHeading: { textTransform: "uppercase", letterSpacing: 1.1, fontWeight: "700", fontSize: 12, color: "#664C6B", paddingHorizontal: 18, paddingTop: 22, paddingBottom: 9 },
  chevron: { width: 9, height: 9, marginRight: 4, borderRightWidth: 1.7, borderTopWidth: 1.7, borderColor: "#705674", transform: [{ rotate: "45deg" }] },
  pressed: { backgroundColor: "#EEE5F0" },
  pageTitle: { fontSize: 28, fontWeight: "700", letterSpacing: -0.8, color: "#302831" },
  name: { fontSize: 19, fontWeight: "600", color: "#302831" },
  meta: { fontSize: 14, color: "#655C67" },
  directory: { backgroundColor: "#FFFDFC", borderRadius: 16, borderWidth: 1, borderColor: "#E4DFE3", overflow: "hidden" },
  entry: { paddingHorizontal: 16, paddingVertical: 12, gap: 3, borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#E4DFE3" },
  menuRow: { backgroundColor: "#FFFDFC", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 16, paddingVertical: 14, minHeight: 48, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#E4DFE3" },
  entryName: { fontWeight: "500", flexShrink: 1, fontSize: 16, color: "#302831" },
  identity: { flexDirection:"row", alignItems:"center", gap:12 },
  address: { flexShrink:1, fontSize:16, color:"#413947" },
  change: { minHeight:44, justifyContent:"center" },
  linkText: { color:"#61418B", fontWeight:"600" },
  linkAction: { minHeight:44, alignSelf:"center", justifyContent:"center" },
  page: { gap: 16 }, field: { minHeight: 46, padding: 12, backgroundColor: "#FFFEFC", borderColor: "#CFC4CD", borderWidth: 1, borderRadius: 12 },
  button: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 18, borderRadius: 14, backgroundColor: "#EADDF4" },
  error: { color: "#812C36" },
});
