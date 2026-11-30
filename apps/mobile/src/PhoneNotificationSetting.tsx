import React, { useEffect, useRef, useState } from "react";
import {NotificationPreferences} from "./NotificationPreferences";
import { ActivityIndicator, AppState, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { ApiError, type Profile } from "./agentApi";
import { disablePush, enablePush, phonePushEnabled } from "./mobilePush";

export function PhoneNotificationSetting({ origin, profile }: { origin:string; profile:Profile }) {
  const [enabled,setEnabled] = useState<boolean>();
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const [revision,refresh] = useState(0);
  const changing = useRef(false);
  const lifetime = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    const read = async () => {
      if (changing.current) return;
      try {
        const value = await phonePushEnabled(origin,profile.membership_id,controller.signal);
        if (!controller.signal.aborted && !changing.current) { setEnabled(value); setMessage(""); }
      } catch (e) {
        if (controller.signal.aborted || changing.current) return;
        setEnabled(undefined);
        setMessage(e instanceof ApiError && e.status === 404
          ? "Phone notifications aren’t available in this workspace yet."
          : "Couldn’t check this phone’s settings.");
      }
    };
    void read();
    const sub = AppState.addEventListener("change", state => { if (state === "active") void read(); });
    return () => { controller.abort(); sub.remove(); };
  },[origin,profile.membership_id,revision]);

  async function change(value:boolean) {
    const controller = lifetime.current;
    if (!controller || changing.current || enabled === undefined) return;
    changing.current = true;
    setBusy(true);
    setMessage("");
    try {
      if (value) await enablePush(origin,profile,controller.signal);
      else await disablePush(origin,profile.membership_id,controller.signal);
      if (!controller.signal.aborted) setEnabled(value);
    } catch (e) {
      if (!controller.signal.aborted) setMessage(e instanceof Error ? e.message : "Couldn’t save this setting.");
    } finally {
      changing.current = false;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <View style={styles.section}>
    <View style={styles.row}>
      <View style={styles.copy}>
        <Text style={styles.label}>Allow notifications</Text>
        <Text style={styles.description}>Mentions and workspace alerts on this phone.</Text>
      </View>
      {enabled === undefined && !message
        ? <ActivityIndicator accessibilityLabel="Checking notifications" color="#705484"/>
        : <Switch accessibilityLabel="Allow notifications on this phone" value={enabled ?? false}
            disabled={busy || enabled === undefined} onValueChange={change}
            trackColor={{false:"#DBD6DC",true:"#8465AB"}}/>}
    </View>
    {!!message && <View style={styles.feedback}>
      <Text accessibilityLiveRegion="polite" style={styles.description}>{message}</Text>
      {enabled === undefined && <Pressable accessibilityRole="button" hitSlop={8} onPress={()=>{setMessage("");refresh(n=>n+1);}}>
        <Text style={styles.retry}>Check again</Text>
      </Pressable>}
    </View>}
    <NotificationPreferences key={profile.membership_id} origin={origin} readOnly={!!profile.support||profile.demo||profile.billing.paused}/>
  </View>;
}

const styles = StyleSheet.create({
  section:{paddingHorizontal:18,paddingTop:18,paddingBottom:22},
  row:{flexDirection:"row",alignItems:"center",gap:16,padding:16,backgroundColor:"#FFFFFF",borderRadius:16,borderWidth:StyleSheet.hairlineWidth,borderColor:"#DDD8DD"},
  copy:{flex:1,gap:5},
  label:{fontSize:17,fontWeight:"600",color:"#302732"},
  description:{fontSize:14,lineHeight:20,color:"#605963"},
  feedback:{paddingTop:12,gap:8},
  retry:{fontSize:15,fontWeight:"600",color:"#664680"},
});
