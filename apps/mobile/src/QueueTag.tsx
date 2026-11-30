import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

const QUEUE_COLORS = {
  plum: { soft: "#F1E8F7", ink: "#5B3A78", dot: "#8B5FB0", label: "Plum" },
  blue: { soft: "#E4EEFB", ink: "#1F4E8C", dot: "#3B7BD4", label: "Blue" },
  teal: { soft: "#DDF3F1", ink: "#0F5E59", dot: "#1E9C93", label: "Teal" },
  green: { soft: "#E3F4E6", ink: "#22613A", dot: "#3C9A5C", label: "Green" },
  amber: { soft: "#FBEFD2", ink: "#7A5306", dot: "#C98A0B", label: "Amber" },
  orange: { soft: "#FCE7DA", ink: "#8A3F12", dot: "#D9702B", label: "Orange" },
  rose: { soft: "#FBE3EA", ink: "#8E2548", dot: "#D2527E", label: "Rose" },
  slate: { soft: "#ECEEF1", ink: "#414956", dot: "#7A8494", label: "Grey" },
} as const;

export function QueueTag({ name, color, onPress }: { onPress?: () => void; name?: string | null; color?: string | null }) {
  if (!name) return null;
  const tone = color && Object.prototype.hasOwnProperty.call(QUEUE_COLORS, color)
    ? QUEUE_COLORS[color as keyof typeof QUEUE_COLORS] : QUEUE_COLORS.slate;
  const tag = <View accessible accessibilityLabel={"Queue: " + name} style={[s.tag, { backgroundColor: tone.soft }]}>
    <View style={[s.dot, { backgroundColor: tone.dot }]} />
    <Text numberOfLines={1} style={[s.name, { color: tone.ink }]}>{name}</Text>
  </View>;
  return onPress ? <Pressable accessibilityRole="button" accessibilityLabel={"Open " + name + " queue"} onPress={onPress} style={{minHeight:44,justifyContent:"center",alignSelf:"flex-start"}}>{tag}</Pressable> : tag;
}
const s = StyleSheet.create({
  tag: { flexDirection: "row", alignSelf: "flex-start", alignItems: "center", maxWidth: "100%", paddingHorizontal: 7, paddingVertical: 3, gap: 5, borderRadius: 6 },
  dot: { width: 5, height: 5, borderRadius: 3 },
  name: { flexShrink: 1, fontSize: 12, fontWeight: "500" },
});
