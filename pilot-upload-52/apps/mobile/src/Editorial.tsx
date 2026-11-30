import React from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

export const serif = Platform.select({
  ios: "Georgia",
  android: "serif",
  web: "Georgia, serif",
});

export function PageHeading({
  title,
  detail,
}: {
  title: string;
  detail?: string;
}) {
  return (
    <View style={styles.mast}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      {detail && <Text style={styles.detail}>{detail}</Text>}
    </View>
  );
}

export const styles = StyleSheet.create({
  mast: {
    flexDirection: "row",
    alignItems: "baseline",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: 8,
    paddingBottom: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "#CFC4CD",
  },
  heading: {
    fontFamily: serif,
    fontSize: 44,
    letterSpacing: -2.1,
    color: "#30232D",
  },
  detail: { color: "#675766", fontSize: 13 },
  eyebrow: {
    fontSize: 11,
    fontWeight: "700",
    color: "#72546E",
    letterSpacing: 1.1,
  },
  group: { backgroundColor: "#322632", borderRadius: 18, padding: 20, gap: 9 },
  light: { color: "#E9D6EF", fontSize: 13, fontWeight: "600" },
  lead: { fontFamily: serif, color: "#FFF9F3", fontSize: 29, lineHeight: 34 },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: 78,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "#D5CBD2",
    paddingVertical: 12,
  },
  tile: {
    width: 42,
    height: 42,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#E9DBEC",
  },
  hash: { fontFamily: serif, fontSize: 25, color: "#543C56" },
  grow: { flex: 1, gap: 4 },
  chevron: { fontSize: 22, color: "#766875" },
});
