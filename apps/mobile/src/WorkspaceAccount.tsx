import {nativeSession,onSessionExpired,saveToken,sessionToken,forgetToken} from "./sessionTransport";
import {RelayLoading} from "./RelayLoading";
import {PasswordChange} from "./PasswordChange";
import { PhoneNotificationSetting } from "./PhoneNotificationSetting";
import { NotificationPreferences } from "./NotificationPreferences";
import { disablePush } from "./mobilePush";
import * as Updates from "expo-updates";
import { Brand } from "./Brand";
import React, { useEffect, useRef, useState } from "react";
import { BackHandler, Image, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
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
    {working ? <RelayLoading size="inline" label={status || "Checking for updates"}/> : !!status && <Text accessibilityLiveRegion="polite" style={s.meta}>{status}</Text>}
  </View>;
}

type AccountSection = "Profile" | "People" | "Teams" | "Phone notifications" | "App updates" | "Change password" | "Switch workspace" | "Sign out";

const sectionIcons = {
  Profile: require("./account.png"),
  People: require("../assets/account/people.png"),
  Teams: require("../assets/account/teams.png"),
  "Phone notifications": require("./notification-bell.png"),
  "App updates": require("../assets/account/update.png"),
  "Change password": require("../assets/account/lock.png"),
  "Switch workspace": require("../assets/account/switch.png"),
  "Sign out": require("../assets/account/logout.png"),
};

function AccountPages({ profile, directory, busy, load, signOut, expire, origin, setDetail, signedInEmail, switchDesk }: {
  profile: Profile; signedInEmail: string; switchDesk:(desk:string)=>void; directory?: Directory; busy: boolean; load: () => void; signOut: () => void; expire:()=>void; origin:string; setDetail:(detail:boolean)=>void;
}) {
  const [section, setSection] = useState<AccountSection>();
  const [alertPreferences, setAlertPreferences] = useState(false);
  useEffect(() => { setDetail(!!section); return () => setDetail(false); }, [section, setDetail]);
  const [entry, setEntry] = useState<{ name: string; detail: string }>();
  function back() {
    if (alertPreferences) setAlertPreferences(false);
    else if (entry) setEntry(undefined);
    else setSection(undefined);
  }
  useEffect(() => {
    if (!section) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => { back(); return true; });
    return () => sub.remove();
  }, [section, entry, alertPreferences]);

  function row(label: string, press: () => void, key = label, icon?: number, divided = false, value?: string) {
    return <Pressable key={key} accessibilityRole="button" accessibilityLabel={value ? label + ", " + value : label} onPress={press} style={({ pressed }) => [s.menuRow, pressed && s.pressed]}>
      {icon && <Image accessible={false} source={icon} style={s.rowIcon}/>}
      <View style={[s.rowContent, divided && s.divider]}><Text style={s.entryName}>{label}</Text>{value && <Text style={s.rowValue}>{value}</Text>}<View accessible={false} style={s.chevron}/></View>
    </Pressable>;
  }
  if (!section) {
    function show(item: AccountSection) {
      setSection(item);
      if (!directory && (item === "People" || item === "Teams")) load();
    }
    function group(title: string, items: AccountSection[]) {
      if (!items.length) return null;
      return <View><Text accessibilityRole="header" style={s.groupHeading}>{title}</Text>
        <View style={s.directory}>{items.map((item,index) => row(item === "Profile" ? "My profile" : item, () => show(item), item, sectionIcons[item], index > 0, item === "Switch workspace" ? profile.workspace.name : undefined))}</View>
      </View>;
    }
    const names = profile.display_name.trim().split(/\s+/);
    const initials = [names[0], ...(names.length > 1 ? [names[names.length-1]] : [])].map(name => Array.from(name)[0]).join("").toUpperCase();
    return <ScrollView contentContainerStyle={s.overview}>
        <View style={s.profileHeader}><View style={s.avatar}><Text style={s.initials}>{initials}</Text></View>
          <View style={{flex:1,gap:3}}><Text accessibilityRole="header" style={s.name}>{profile.display_name}</Text>
            <Text style={s.meta}>{signedInEmail || profile.workspace.name}</Text><Text style={s.role}>{profile.role_name}</Text></View></View>
        {(profile.desks?.length ?? 0) > 1 && <View>
          <Text accessibilityRole="header" style={s.groupHeading}>Active desk</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Active desk" style={s.deskTrack}>
            {profile.desks!.map(desk => {
              const selected = profile.desk === desk;
              return <Pressable key={desk} accessibilityRole="radio" accessibilityState={{checked:selected,disabled:busy}}
                disabled={busy} onPress={()=>{if(!selected)switchDesk(desk);}}
                style={[s.deskSegment,selected && s.deskSelected]}>
                <Text style={[s.deskLabel,selected && s.deskSelectedLabel]}>{desk==="employee" ? "Employee" : "Customer"}</Text>
              </Pressable>;
            })}
          </View>
        </View>}
        {group("Workspace", ["Profile", "People", "Teams"])}
        {group("Settings", [...(!profile.demo && !profile.support ? ["Change password" as const] : []), ...(Platform.OS !== "web" ? ["Phone notifications" as const] : []), ...(Updates.isEnabled ? ["App updates" as const] : [])])}
        {group("Session", ["Switch workspace", "Sign out"])}
    </ScrollView>;
  }
  const detailRow = (label: string, value: string) => <View style={s.detailRow}>
    <Text style={s.detailLabel}>{label}</Text>
    <Text style={s.detailValue}>{value}</Text>
  </View>;
  const isDirectory = section === "People" || section === "Teams";
  return <View style={s.detailScreen}>
    <View style={s.toolbar}>
      <Pressable accessibilityRole="button" accessibilityLabel={"Back to " + (entry || alertPreferences ? section : "Account")} onPress={back} style={s.backAction}>
        <View style={[s.chevron, s.backChevron]}/>
      </Pressable>
      <Text accessibilityRole="header" style={s.detailTitle}>{alertPreferences ? "Alert preferences" : entry?.name ?? (section === "Profile" ? "My profile" : section)}</Text>
      {!entry && isDirectory && <Pressable accessibilityRole="button" disabled={busy} onPress={load} style={s.change}>
        {busy?<RelayLoading size="inline" compact label="Refreshing directory"/>:<Text style={s.linkText}>Refresh</Text>}
      </Pressable>}
    </View>
    <ScrollView key={alertPreferences ? "preferences" : entry ? section + entry.name : section} keyboardShouldPersistTaps="handled" contentContainerStyle={s.detailBody}>
    {entry ? <>
      <Text style={s.groupHeading}>{section === "People" ? "Person details" : "Team details"}</Text>
      {detailRow(section === "People" ? "Responsibilities" : "Team lead", entry.detail)}
      {detailRow("Workspace", profile.workspace.name)}
    </> : <>
      {section==="Change password" && <PasswordChange origin={origin} expire={expire}/>}
      {section === "Profile" && <>
        <Text style={s.groupHeading}>Workspace profile</Text>
        {detailRow("Workspace", profile.workspace.name)}
        {detailRow("Role", profile.role_name)}
        {detailRow("Desk", profile.desk)}
      </>}
      {isDirectory && !directory && busy && <RelayLoading/>}
      {isDirectory && (directory || !busy) && <>
        <Text style={s.groupHeading}>{profile.workspace.name}</Text>
        {directory && (section === "People"
          ? directory.people.map(person => row(person.display_name, () => setEntry({name: person.display_name, detail: person.responsibilities || "None listed"}), person.id))
          : directory.teams.map(team => row(team.name, () => setEntry({name: team.name, detail: team.lead_name || "Unassigned"}), team.id)))}
        {directory && !(section === "People" ? directory.people : directory.teams).length &&
          <View style={s.empty}><View style={s.emptyIcon}><Image accessible={false} source={sectionIcons[section]} style={s.rowIcon}/></View><Text style={s.name}>No {section.toLowerCase()} yet</Text><Text style={s.meta}>{section === "People" ? "Workspace members appear here." : "Workspace teams appear here."}</Text></View>}
      </>}
      {section === "Phone notifications" && (alertPreferences
        ? <NotificationPreferences origin={origin} readOnly={!!profile.support || profile.demo || profile.billing.paused}/>
        : <>
          <PhoneNotificationSetting origin={origin} profile={profile}/>
          <View style={s.directory}>{row("Alert preferences", () => setAlertPreferences(true), "preferences", sectionIcons["Phone notifications"])}</View>
        </>)}
      {section === "App updates" && <>
        <Text style={s.groupHeading}>Installed app</Text>
        {detailRow("Application", "LogaRelay")}
        {Updates.channel && detailRow("Update channel", Updates.channel)}
        <AppUpdateButton/>
      </>}
      {(section === "Sign out" || section==="Switch workspace") && <>
        <Text style={s.groupHeading}>Current session</Text>
        {detailRow("Signed in as", profile.display_name)}
        {detailRow("Workspace", profile.workspace.name)}
        <View style={s.actionArea}>
          <Text style={s.meta}>{section==="Switch workspace"?"End this session and sign in to another workspace.":"Sign out on this device?"}</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={signOut} style={s.primaryAction}>
            <Text style={s.primaryLabel}>{section==="Switch workspace"?"Continue to sign-in":"Sign out"}</Text>
          </Pressable>
        </View>
      </>}
    </>}
    </ScrollView>
  </View>;
}

export function WorkspaceAccount({ origin }: { origin: string }) {
  const [accountDetail,setAccountDetail] = useState(false);
  const [profile, setProfile] = useState<Profile>();
  const [directory, setDirectory] = useState<Directory>();
  const [choices, setChoices] = useState<Workspace[]>([]);
  const [email, setEmail] = useState("");
  const [signedInEmail, setSignedInEmail] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [stage, setStage] = useState<"email"|"password"|"register"|"link">("email");
  const [sso,setSso]=useState(false), [workspace,setWorkspace]=useState("");
  const [link, setLink] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [initialCheck,setInitialCheck]=useState(true);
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

  async function identify(signal: AbortSignal, authenticatedEmail = "") {
    const me = await request<Profile>(origin, "staff/me", signal);
    if (!me) throw new Error("The server returned an empty profile.");
    if (!signal.aborted) { setProfile(me); setSignedInEmail(authenticatedEmail); }
  }
  useEffect(() => {
    let active=true;
    setInitialCheck(true);
    void run(identify, true).finally(()=>{if(active)setInitialCheck(false);});
    return () => { active=false;controller.current?.abort(); controller.current = null; };
  }, [origin]);

  useEffect(() => onSessionExpired(clearAccount), [origin]);
  function clearAccount(){
    controller.current?.abort(); controller.current=null; setBusy(false); setProfile(undefined); setDirectory(undefined); setEmail(""); changeEmail();
  }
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
      const endpoint = nativeSession ? "staff/app-sessions" : "staff/sessions";
      const result = await request<{ workspaces: Workspace[] } | {token:string}>(origin, endpoint + (token ? "/link" : ""), signal, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(token ? {token,workspace} : { email: email.trim(), password, workspace }),
      });
      if (signal.aborted) return;
      if (result && "workspaces" in result) { setChoices(result.workspaces); return; }
      if (nativeSession) {
        if (!result || !("token" in result)) throw new Error("The workspace did not issue an app session.");
        await saveToken(origin,result.token);
      }
      setVisible(false); setPassword(""); setLink(""); setStage("email"); setChoices([]); await identify(signal, token ? "" : email.trim());
    });
  }

  if(initialCheck)return <RelayLoading size="page"/>;
  if (!profile && sso) return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={auth.container}><View style={auth.panel}>
    <Brand/><Text accessibilityRole="header" style={auth.title}>Workspace single sign-on</Text>
    <Text>Enter your workspace slug to continue with your organization.</Text>
    <TextInput accessibilityLabel="Workspace slug" autoCapitalize="none" autoCorrect={false} style={auth.field} value={workspace} onChangeText={setWorkspace}/>
    <AuthButton label="Continue in browser" disabled={busy||!workspace.trim()} onPress={()=>void run(async signal=>{
      const token=await (await import("./appSso")).appSso(origin,workspace.trim(),signal);
      if(!token || signal.aborted)return;
      await saveToken(origin,token);await identify(signal);setSso(false);
    })}/>
    {!!error&&<Text accessibilityRole="alert">{error}</Text>}
    <AuthButton secondary label="Back to sign in" disabled={busy} onPress={()=>{setError("");setSso(false);}}/>
  </View></ScrollView>;
  if (!profile && stage === "register") return <Register origin={origin} back={()=>setStage("email")}/>;
  if (!profile && stage === "email" && !choices.length) {
    const advance = () => {
      if (busy) return;
      if (!validEmail(email)) { setError("Enter a valid work email."); return; }
      setError("");
      setStage("password");
    };
    return <ScrollView automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" contentContainerStyle={signInStyles.screen}>
      <View style={signInStyles.column}>
        <Brand />
        <View style={signInStyles.form}>
          <Text accessibilityRole="header" style={signInStyles.heading}>Sign in</Text>
          <View style={signInStyles.fieldGroup}>
            <Text style={signInStyles.fieldLabel}>Work email</Text>
            <TextInput style={signInStyles.input} accessibilityLabel="Work email" placeholder="you@company.com"
              placeholderTextColor="#827B85" autoCapitalize="none" autoCorrect={false} keyboardType="email-address"
              autoComplete="email" editable={!busy} value={email} onChangeText={value=>{setEmail(value);setError("");}}
              returnKeyType="next" onSubmitEditing={advance}/>
          </View>
          {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
          <AuthButton pending={busy?"Connecting":undefined} label="Continue" disabled={busy} onPress={advance}/>
          <Pressable accessibilityRole="link" accessibilityHint="Opens your organization's sign-in page in the browser"
            disabled={busy} style={signInStyles.linkArea} onPress={()=>void run(async()=>{
              if(nativeSession){setSso(true);return;}
              if(!validEmail(email)) throw new Error("Enter your work email first.");
              const base=origin || (typeof location!=="undefined"?location.origin:"");
              await Linking.openURL(base+"/v1/staff/sso/start?email="+encodeURIComponent(email.trim()));
            })}><Text style={signInStyles.link}>Use single sign-on</Text></Pressable>
        </View>
        <View style={signInStyles.footer}>
          <Pressable accessibilityRole="link" disabled={busy} style={signInStyles.linkArea} onPress={()=>{setError("");setStage("register");}}>
            <Text style={signInStyles.link}>Create a workspace</Text>
          </Pressable>
        </View>
      </View>
    </ScrollView>;
  }
  const panel = <View style={profile ? s.page : auth.panel}>
    {!profile && <Brand />}
    {!profile && <Text accessibilityRole="header" style={auth.title}>{choices.length ? "Choose your workspace" : stage==="email" ? "Sign in to LogaRelay" : stage==="link" ? "Check your email" : "Enter your password"}</Text>}
    {profile ? <AccountPages switchDesk={desk=>{if(!profile.desks?.includes(desk) || busy)return;setDirectory(undefined);setProfile({...profile,desk});}} signedInEmail={signedInEmail} setDetail={setAccountDetail} expire={clearAccount} origin={origin} profile={profile} directory={directory} busy={busy}
      load={() => void run(async signal => {
        const data = await request<Directory>(origin, "agent/directory", signal, { headers: { "x-desk": profile.desk } });
        if (!signal.aborted) setDirectory(data);
      })}
      signOut={() => void run(async signal => {
        await disablePush(origin,profile.membership_id,signal);
        const token = await sessionToken(origin);
        await request(origin, nativeSession ? "staff/app-sessions" : "staff/sessions", signal, { method: "DELETE" });
        if(token) await forgetToken(origin,token);
        if (!signal.aborted) clearAccount();
      })}/> : <>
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
    {busy && !profile && <RelayLoading size="inline" label="Connecting"/>}
    {!!error && <Text accessibilityRole="alert" style={s.error}>{error}</Text>}
  </View>;
  return profile ? <LiveDesk key={profile.membership_id} origin={origin} profile={profile} expire={clearAccount} account={panel} accountDetail={accountDetail}/> : <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={auth.container}>{panel}</ScrollView>;
}

const s = StyleSheet.create({
  toolbar: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal:18, paddingTop:8, paddingBottom:12 },
  backAction: { alignItems: "center", justifyContent:"center", width:44, height:44, borderRadius:22, borderWidth:1, borderColor:"#DDDADF" },
  backChevron: { marginRight:0,marginLeft:3,borderColor:"#202022",transform: [{ rotate: "-135deg" }] },
  detailTitle: { flex:1, fontWeight:"700", fontSize:22, letterSpacing:-0.6, color:"#272329" },
  detailRow: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: 8, minHeight: 52, paddingVertical: 15, paddingHorizontal: 18, backgroundColor: "#FFFDFC", borderBottomWidth: StyleSheet.hairlineWidth, borderColor: "#E4DFE3" },
  detailLabel: { color: "#695E6A", fontSize: 15 },
  detailValue: { flexGrow: 1, flexShrink: 1, textAlign: "right", color: "#332635", fontSize: 16, fontWeight: "500" },
  bodyCopy: { padding: 18, fontSize: 15, color: "#655C67" },
  actionArea: { padding: 18, gap: 12 },
  primaryAction: { alignSelf:"flex-start", minHeight: 46, borderRadius: 23, paddingHorizontal: 16, paddingVertical: 12, alignItems: "center", justifyContent: "center", backgroundColor: "#202022" },
  primaryLabel: { color: "#FFFDFC", fontSize: 16, fontWeight: "600" },
  deskTrack:{flexDirection:"row",backgroundColor:"#F0EEF2",borderRadius:16,padding:3,gap:3},
  deskSegment:{flex:1,minHeight:44,borderRadius:13,alignItems:"center",justifyContent:"center",paddingHorizontal:8,paddingVertical:7},
  deskSelected:{backgroundColor:"#322D38"},deskLabel:{fontSize:15,fontWeight:"500",color:"#514D55"},deskSelectedLabel:{color:"white",fontWeight:"600"},
  overview: { paddingHorizontal:18, paddingTop:12, paddingBottom:28 },
  detailScreen: {flex:1,backgroundColor:"white"},
  detailBody: {paddingHorizontal:18,paddingBottom:32},
  rowValue:{maxWidth:"44%",flexShrink:1,textAlign:"right",fontSize:14,color:"#717178"},
  role:{fontSize:14,color:"#717178"},
  emptyIcon:{width:52,height:52,borderRadius:17,backgroundColor:"#F2F2F4",alignItems:"center",justifyContent:"center",marginBottom:6},
  profileHeader:{flexDirection:"row",alignItems:"center",gap:15,marginBottom:4},
  avatar:{width:62,height:62,borderRadius:31,alignItems:"center",justifyContent:"center",backgroundColor:"#F2F2F3"},
  initials:{fontSize:21,fontWeight:"700",color:"#19191B"},
  rowIcon:{width:19,height:19,tintColor:"#222225",resizeMode:"contain"},
  rowContent:{flex:1,flexDirection:"row",alignItems:"center",justifyContent:"space-between",minHeight:52,paddingVertical:12,paddingRight:16,gap:10},
  divider:{borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#DDDADF"},
  empty:{alignItems:"center",paddingVertical:48,gap:12},
  overviewTitle: { fontFamily: serif, fontSize: 31, letterSpacing: -1, color: "#352836", paddingHorizontal: 18, paddingTop: 4 },
  groupHeading: { fontWeight: "600", fontSize: 17, color: "#302831", paddingTop: 22, paddingBottom: 9 },
  chevron: { width: 7, height: 7, marginRight: 3, borderRightWidth: 1.7, borderTopWidth: 1.7, borderColor: "#828288", transform: [{ rotate: "45deg" }] },
  pressed: { backgroundColor: "#F2F2F4" },
  pageTitle: { fontSize: 28, fontWeight: "700", letterSpacing: -0.8, color: "#302831" },
  name: { fontSize: 21, letterSpacing:-0.55, fontWeight: "700", color: "#171719" },
  meta: { fontSize: 14, color: "#655C67" },
  directory: { backgroundColor: "white", borderRadius: 17, borderWidth: 1, borderColor: "#E4DFE3", overflow: "hidden" },
  entry: { paddingHorizontal: 16, paddingVertical: 12, gap: 3, borderTopWidth: StyleSheet.hairlineWidth, borderColor: "#E4DFE3" },
  menuRow: { backgroundColor: "white", flexDirection: "row", alignItems: "center", gap: 16, paddingLeft: 18 },
  entryName: { flex: 1, fontSize: 16, color: "#302831" },
  identity: { flexDirection:"row", alignItems:"center", gap:12 },
  address: { flexShrink:1, fontSize:16, color:"#413947" },
  change: { minHeight:44, justifyContent:"center" },
  linkText: { color:"#61418B", fontWeight:"600" },
  linkAction: { minHeight:44, alignSelf:"center", justifyContent:"center" },
  page: { flex:1 }, field: { minHeight: 46, padding: 12, backgroundColor: "#FFFEFC", borderColor: "#CFC4CD", borderWidth: 1, borderRadius: 12 },
  button: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start", paddingHorizontal: 18, borderRadius: 14, backgroundColor: "#EADDF4" },
  error: { color: "#812C36" },
});

const signInStyles = StyleSheet.create({
  screen: { flexGrow: 1, alignItems: "center", backgroundColor: "white", paddingHorizontal: 26 },
  column: { flexGrow: 1, width: "100%", maxWidth: 420, paddingTop: 36, paddingBottom: 12 },
  form: { marginTop: 64, gap: 14 },
  heading: { fontFamily: serif, fontSize: 38, color: "#211D24", marginBottom: 12 },
  fieldGroup: { gap: 8 },
  fieldLabel: { fontSize: 15, fontWeight: "500", color: "#342F37" },
  input: { minHeight: 52, borderWidth: 1, borderRadius: 12, borderColor: "#BEB7C2", paddingHorizontal: 15, fontSize: 16, color: "#211D24" },
  linkArea: { alignSelf: "center", minHeight: 44, paddingHorizontal: 8, justifyContent: "center" },
  link: { fontSize: 15, color: "#584261", textDecorationLine: "underline" },
  footer: { marginTop: "auto", paddingTop: 40 }
});