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
        style={({ pressed }) => [s.tab, selected && s.active, pressed && s.pressed]}>
        <Image accessible={false} source={icon} style={[s.icon, selected && s.activeIcon]} />
        <Text style={[s.label, selected && s.activeLabel]}>{name}</Text>
      </Pressable>;
    })}
  </View>;
}

const s = StyleSheet.create({
  bar: {
    flexDirection: "row", marginHorizontal: 10, marginTop: 4, marginBottom: 4, padding: 4,
    borderRadius: 32, borderWidth: 1, borderColor: "#E3DDE5", backgroundColor: "#FFFFFF",
    shadowColor: "#34253D", shadowOffset: { width: 0, height: 2 }, shadowRadius: 6, shadowOpacity: 0.10, elevation: 3,
  },
  tab: { flex: 1, minHeight: 48, paddingVertical: 5, gap: 3, alignItems: "center", justifyContent: "center", borderRadius: 24 },
  active: { backgroundColor: "#E9DFFF" },
  pressed: { opacity: 0.7 },
  icon: { width: 21, height: 21, tintColor: "#645D66" },
  activeIcon: { tintColor: "#432C57" },
  label: { textAlign: "center", color: "#645D66", fontSize: 11, fontWeight: "500" },
  activeLabel: { color: "#392447", fontWeight: "700" },
});