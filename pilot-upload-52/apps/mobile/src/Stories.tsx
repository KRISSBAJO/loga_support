import React, { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { serif } from "./Editorial";

const stories = [
  { label: "Inbox", title: "Pick up a request", body: "Open an assigned conversation to read its history. Choose Internal note to talk to your team or Customer reply to answer the customer.", icon: require("./inbox.png"), color: "#EEE1C8" },
  { label: "Channels", title: "Bring in your team", body: "Open a team channel to read the handoff and add your own update.", icon: require("./channels.png"), color: "#DECFE9" },
  { label: "Activity", title: "Catch up on an assignment", body: "See your unread update and jump directly to the conversation that needs your attention.", icon: require("./activity.png"), color: "#E4D4CB" },
  { label: "Account", title: "Meet your workspace", body: "Visit Account to see your workspace details and explore the people and teams directory.", icon: require("./account.png"), color: "#D7DFD5" },
] as const;
import { Image } from "react-native";

export function Stories({ open }: { open: (tab: typeof stories[number]["label"]) => void }) {
  const [index, setIndex] = useState<number | null>(null);
  const active = index === null ? undefined : stories[index];
  return <View style={s.section}>
    <Text accessibilityRole="header" style={s.heading}>Stories</Text>
    <View style={s.row}>{stories.map((story, i) => <Pressable key={story.label} style={s.item} accessibilityRole="button" accessibilityLabel={story.label + " story"} onPress={() => setIndex(i)}>
      <View style={[s.circle, {backgroundColor: story.color}]}><Image source={story.icon} style={s.icon} /></View><Text style={s.label}>{story.label}</Text>
    </Pressable>)}</View>
    <Modal visible={!!active} transparent animationType="fade" onRequestClose={() => setIndex(null)}>
      {active && index !== null && <View style={s.scrim}><View style={s.panel} accessibilityViewIsModal>
        <View style={s.top}><Text style={s.meta}>{active.label} · {index+1} of {stories.length}</Text><Pressable accessibilityRole="button" onPress={() => setIndex(null)} style={s.control}><Text>Close</Text></Pressable></View>
        <Text accessibilityRole="header" style={s.title}>{active.title}</Text><Text style={s.body}>{active.body}</Text>
        <Pressable accessibilityRole="button" style={s.primary} onPress={() => { setIndex(null); open(active.label); }}><Text style={s.white}>Open {active.label}</Text></Pressable>
        <View style={s.top}>{index > 0 && <Pressable accessibilityRole="button" style={s.control} onPress={() => setIndex(index-1)}><Text>Previous</Text></Pressable>}
        {index < stories.length-1 && <Pressable accessibilityRole="button" style={s.control} onPress={() => setIndex(index+1)}><Text>Next story →</Text></Pressable>}</View>
      </View></View>}
    </Modal>
  </View>;
}
const s = StyleSheet.create({
 section:{gap:10,marginBottom:18},heading:{fontFamily:serif,fontSize:25,color:"#332730"},row:{flexDirection:"row",gap:8},item:{flex:1,alignItems:"center",gap:5},circle:{height:48,width:48,borderRadius:24,justifyContent:"center",alignItems:"center"},icon:{width:24,height:24},label:{fontSize:12,color:"#49384C",fontWeight:"600"},
 scrim:{flex:1,backgroundColor:"rgba(37,27,37,0.65)",alignItems:"center",justifyContent:"center",padding:20},panel:{width:"100%",maxWidth:440,padding:22,gap:14,backgroundColor:"#FFFBF7",borderRadius:24},top:{flexDirection:"row",alignItems:"center",justifyContent:"space-between"},meta:{color:"#705870"},control:{minHeight:44,justifyContent:"center",paddingHorizontal:8},title:{fontFamily:serif,fontSize:34,color:"#342533"},body:{color:"#574B55",fontSize:16,lineHeight:24},primary:{backgroundColor:"#382839",minHeight:46,borderRadius:14,alignItems:"center",justifyContent:"center"},white:{color:"white",fontWeight:"600"}
});
