import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import type { Route, Tab } from "./liveData";

const tabs = [
  { name: "Home", icon: require("./home.png") },
  { name: "Inbox", icon: require("./inbox.png") },
  { name: "Channels", icon: require("./channels.png") },
  { name: "Activity", icon: require("./activity.png") },
  { name: "Account", icon: require("./account.png") },
] as const;

export function BottomNav({ active, select }: { active: Route["screen"]; select: (tab: Tab) => void }) {
  return <View style={s.bar} accessibilityRole="tablist">
    {tabs.map(({ name, icon }) => {
      const selected = name === active;
      return <Pressable key={name} accessibilityRole="tab" accessibilityLabel={name}
        accessibilityState={{ selected }} onPress={() => select(name)}
        style={({ pressed }) => [s.tab, pressed && s.pressed]}>
        {selected && <View accessible={false} style={s.indicator}/>}
        <Image accessible={false} source={icon} style={[s.icon, selected && s.activeIcon]} />
        <Text style={[s.label, selected && s.activeLabel]}>{name}</Text>
      </Pressable>;
    })}
  </View>;
}

const s = StyleSheet.create({
  bar: {
    flexDirection:"row", backgroundColor:"#FFFFFF", borderTopColor:"#E3DDE5", borderTopWidth:StyleSheet.hairlineWidth,
    paddingHorizontal:6,
  },
  tab:{flex:1,minHeight:54,paddingTop:9,paddingBottom:5,gap:3,alignItems:"center",justifyContent:"center"},
  indicator:{position:"absolute",top:0,width:24,height:3,borderRadius:2,backgroundColor:"#865FA7"},
  pressed: { opacity: 0.7 },
  icon: { width: 21, height: 21, tintColor: "#645D66" },
  activeIcon: { tintColor: "#432C57" },
  label: { textAlign: "center", color: "#645D66", fontSize: 11, fontWeight: "500" },
  activeLabel: { color: "#392447", fontWeight: "600" },
});