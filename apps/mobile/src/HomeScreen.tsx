import React from "react";
import {
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Stories } from "./Stories";
import type { Ticket } from "./preview";

type Props = {
  tickets: Ticket[];
  unread: boolean | number;
  openTicket: (id: string) => void;
  openTab: (tab: "Inbox" | "Channels" | "Activity" | "Account") => void;
  openInbox: () => void;
  openActivity: () => void;
};

export function HomeScreen({
  tickets,
  unread,
  openTicket,
  openInbox,
  openActivity,
  openTab,
}: Props) {
  const waiting = tickets.filter(
    (ticket) =>
      ticket.messages.filter((m) => m.audience === "Customer").at(-1)
        ?.author !== "You",
  );
  const [next, ...rest] = waiting;
  const now = new Date();
  return (
    <View style={s.page}>
      <View style={s.mast}>
        <Text accessibilityRole="header" style={s.heading}>
          Today
        </Text>
        <View>
          <Text style={s.day}>
            {now.toLocaleDateString(undefined, { weekday: "long" })}
          </Text>
          <Text style={s.date}>
            {now.toLocaleDateString(undefined, {
              month: "long",
              day: "numeric",
            })}
          </Text>
        </View>
      </View>
      <Stories open={openTab} />
      <View style={s.feature}>
        <Image
          accessible={false}
          source={require("./home-letter.jpg")}
          resizeMode="cover"
          style={s.art}
        />
        <View style={s.featureBody}>
          <Text style={s.kicker}>{next ? "NEXT CONVERSATION" : "INBOX"}</Text>
          <Text style={s.featureTitle}>
            {next?.subject ?? "You’re all caught up."}
          </Text>
          {next && (
            <Text style={s.byline}>
              {next.contact} · {next.team}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={() => (next ? openTicket(next.id) : openInbox())}
            style={({ pressed }) => [s.primary, pressed && s.dim]}
          >
            <Text style={s.primaryText}>
              {next ? "Open conversation" : "Open inbox"} →
            </Text>
          </Pressable>
        </View>
      </View>
      <View style={s.section}>
        <Text accessibilityRole="header" style={s.sectionTitle}>
          Up next
        </Text>
        <Pressable
          accessibilityRole="button"
          onPress={openInbox}
          style={s.link}
        >
          <Text style={s.linkText}>View inbox ↗</Text>
        </Pressable>
      </View>
      {rest.map((ticket) => (
        <Pressable
          key={ticket.id}
          accessibilityRole="button"
          onPress={() => openTicket(ticket.id)}
          style={({ pressed }) => [s.row, pressed && s.dim]}
        >
          <View style={s.rowText}>
            <Text style={s.rowMeta}>
              {ticket.team} · {ticket.reference ?? "#" + ticket.id}
            </Text>
            <Text style={s.subject}>{ticket.subject}</Text>
            <Text style={s.contact}>{ticket.contact}</Text>
          </View>
          <Text style={s.arrow}>›</Text>
        </Pressable>
      ))}
      {!rest.length && (
        <Text style={s.contact}>No other conversations waiting.</Text>
      )}
      <Pressable
        accessibilityRole="button"
        onPress={openActivity}
        style={s.activity}
      >
        <View style={[s.dot, !unread && s.quiet]} />
        <Text style={s.activityText}>
          {unread ? (typeof unread === "number" ? unread : 1) + " unread " + (typeof unread === "number" && unread !== 1 ? "updates" : "update") : "Activity is up to date"}
        </Text>
        <Text style={s.arrow}>›</Text>
      </Pressable>
    </View>
  );
}
const serif = Platform.select({
  ios: "Georgia",
  android: "serif",
  web: "Georgia, serif",
});
const s = StyleSheet.create({
  page: { paddingBottom: 4 },
  mast: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  heading: {
    fontFamily: serif,
    fontSize: 52,
    letterSpacing: -2.8,
    color: "#30232D",
  },
  day: {
    textAlign: "right",
    fontSize: 14,
    fontWeight: "600",
    color: "#362B34",
  },
  date: { textAlign: "right", fontSize: 13, color: "#6A6067" },
  feature: { backgroundColor: "#322632", borderRadius: 18, overflow: "hidden" },
  art: { width: "100%", height: 148 },
  featureBody: {
    paddingHorizontal: 20,
    paddingVertical: 17,
    alignItems: "flex-start",
  },
  kicker: {
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 1.5,
    color: "#D6C5DF",
  },
  featureTitle: {
    fontFamily: serif,
    fontSize: 29,
    lineHeight: 33,
    letterSpacing: -0.8,
    color: "#FFF9F3",
    marginTop: 7,
  },
  byline: { color: "#EBDFEA", fontSize: 13, marginTop: 6 },
  primary: {
    backgroundColor: "#E6D3F4",
    paddingHorizontal: 15,
    borderRadius: 12,
    minHeight: 44,
    justifyContent: "center",
    marginTop: 15,
  },
  primaryText: { fontWeight: "600", color: "#332039", fontSize: 14 },
  dim: { opacity: 0.8 },
  section: {
    marginTop: 17,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionTitle: {
    fontFamily: serif,
    fontSize: 28,
    letterSpacing: -1,
    color: "#332730",
  },
  link: { minHeight: 44, justifyContent: "center" },
  linkText: { color: "#574262", fontSize: 13, fontWeight: "600" },
  row: {
    minHeight: 80,
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: "#D3C9CD",
  },
  rowText: { flex: 1, gap: 3 },
  rowMeta: { color: "#6F586E", fontSize: 12, fontWeight: "600" },
  subject: {
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.4,
    color: "#332730",
  },
  contact: { color: "#70666B", fontSize: 13 },
  activity: {
    marginTop: 8,
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: "#D3C9CD",
  },
  activityText: { flex: 1, fontSize: 14, color: "#4B3D49" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: "#9264A4" },
  quiet: { backgroundColor: "#A49BA2" },
  arrow: { color: "#736874", fontSize: 21 },
});
