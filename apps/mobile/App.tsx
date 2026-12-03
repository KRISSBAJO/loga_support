import React, { useEffect, useState } from "react";
import {
  BackHandler,

  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { previewTickets, type Message } from "./src/preview";
import { BottomNav } from "./src/BottomNav";
import type { Tab } from "./src/liveData";
import { NotificationBell } from "./src/NotificationBell";
import { Brand } from "./src/Brand";
import { HomeScreen, previewSummary } from "./src/HomeScreen";
import { PageHeading, serif, styles as editorial } from "./src/Editorial";
import { AccountScreen, ChannelsScreen } from "./src/WorkspaceTabs";

import { WorkspaceAccount } from "./src/WorkspaceAccount";
const apiOrigin = process.env.EXPO_PUBLIC_AGENT_API_ORIGIN?.replace(/\/$/, "");
function Action({
  label,
  onPress,
  selected,
  disabled,
}: {
  label: string;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        s.action,
        selected && s.selected,
        (pressed || disabled) && { opacity: 0.55 },
      ]}
    >
      <Text style={s.actionText}>{label}</Text>
    </Pressable>
  );
}

function Desk() {
  const [tickets, setTickets] = useState(previewTickets);
  const [id, setId] = useState<string>();
  const [tab, setTab] = useState<Tab>("Home");
  const [posts, setPosts] = useState<Record<string, string[]>>({});
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<Message["audience"]>("Internal note");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [read, setRead] = useState(false);
  const active = tickets.find((item) => item.id === id);
  const draftKey = id + "/" + mode;
  const draft = drafts[draftKey] ?? "";
  const matches = tickets.filter((t) =>
    [t.subject, t.contact, t.team, t.id]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  useEffect(() => {
    if (!id) return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      setId(undefined);
      return true;
    });
    return () => listener.remove();
  }, [id]);
  function open(ticketId: string) {
    setMode("Internal note");
    setId(ticketId);
  }
  function send() {
    if (!active || !draft.trim()) return;
    const message: Message = {
      author: "You",
      audience: mode,
      body: draft.trim(),
    };
    setTickets((previous) =>
      previous.map((t) =>
        t.id === id ? { ...t, messages: [...t.messages, message] } : t,
      ),
    );
    setDrafts((previous) => ({ ...previous, [draftKey]: "" }));
  }
  return (
    <SafeAreaView style={s.screen}>
      <StatusBar barStyle="dark-content" />
      <KeyboardAvoidingView
        style={s.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <View style={s.brand}>
          <Brand />
          <NotificationBell unread={read ? 0 : 1} open={()=>{setId(undefined);setTab("Activity");}}/>
        </View>
        <ScrollView
          key={id ?? tab}
          contentContainerStyle={s.content}
          keyboardShouldPersistTaps="handled"
        >
          {active ? (
            <>
              <Action label={"‹  " + tab} onPress={() => setId(undefined)} />
              <Text style={s.meta}>
                #{active.id} · {active.team}
              </Text>
              <Text accessibilityRole="header" style={s.title}>
                {active.subject}
              </Text>
              {active.messages.map((m, i) => (
                <View
                  key={i}
                  style={[s.card, m.audience === "Internal note" && s.note]}
                >
                  <Text style={s.meta}>
                    {m.author} ·{" "}
                    {m.audience === "Internal note"
                      ? "Team only"
                      : "Customer conversation"}
                  </Text>
                  <Text style={s.body}>{m.body}</Text>
                </View>
              ))}
              <View style={[s.replyPanel, mode === "Internal note" && s.note]}>
                <View style={s.row}>
                  {(["Internal note", "Customer"] as const).map((value) => (
                    <Action
                      key={value}
                      label={value === "Customer" ? "Customer reply" : value}
                      selected={mode === value}
                      onPress={() => setMode(value)}
                    />
                  ))}
                </View>
                <Text style={s.meta}>
                  {mode === "Internal note"
                    ? "Visible to your team"
                    : "Reply to " + active.contact}
                </Text>
                <TextInput
                  multiline
                  accessibilityLabel={
                    mode === "Internal note"
                      ? "Internal note"
                      : "Customer reply"
                  }
                  value={draft}
                  onChangeText={(value) =>
                    setDrafts((previous) => ({
                      ...previous,
                      [draftKey]: value,
                    }))
                  }
                  placeholder="Write a message…"
                  placeholderTextColor="#726978"
                  style={[s.input, s.composer]}
                />
                <Action
                  disabled={!draft.trim()}
                  selected
                  label={
                    mode === "Customer" ? "Send demo reply" : "Add demo note"
                  }
                  onPress={send}
                />
              </View>
            </>
          ) : (
            <>
              {tab === "Home" ? (
                <HomeScreen
                  summary={previewSummary(tickets, !read)}
                  canAct={false}
                  busy={false}
                  search={value => { setQuery(value); setTab("Inbox"); }}
                  openTicket={open}
                  openInbox={() => {
                    setQuery("");
                    setTab("Inbox");
                  }}
                  openActivity={() => setTab("Activity")}
                  openActivityItem={() => setTab("Activity")}
                  openAlert={() => setTab("Activity")}
                  openChannel={() => setTab("Channels")}
                />
              ) : tab === "Channels" ? (
                <ChannelsScreen posts={posts} setPosts={setPosts} />
              ) : tab === "Account" ? (
                <AccountScreen />
              ) : tab === "Inbox" ? (
                <>
                  <PageHeading
                    title="Inbox"
                    detail={tickets.length + " assigned to you"}
                  />
                  <TextInput
                    accessibilityLabel="Search assigned tickets"
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search tickets or references"
                    placeholderTextColor="#726978"
                    style={s.input}
                  />
                  <Text style={s.listHeading}>Conversations</Text>
                  <View style={s.ticketList}>
                    {matches.map((t, index) => (
                      <Pressable
                        key={t.id}
                        accessibilityRole="button"
                        onPress={() => open(t.id)}
                        style={({ pressed }) => [
                          s.ticketRow,
                          index > 0 && s.divider,
                          pressed && s.pressed,
                        ]}
                      >
                        <View style={s.ticketTop}>
                          <Text style={s.queue}>{t.team}</Text>
                          <Text style={s.meta}>#{t.id}</Text>
                        </View>
                        <Text style={s.subject}>{t.subject}</Text>
                        <View style={s.person}>
                          <Text style={s.avatar}>
                            {t.contact
                              .split(" ")
                              .map((n) => n[0])
                              .join("")}
                          </Text>
                          <Text style={s.meta}>{t.contact}</Text>
                        </View>
                      </Pressable>
                    ))}
                    {!matches.length && (
                      <Text style={s.ticketRow}>No matching tickets.</Text>
                    )}
                  </View>
                </>
              ) : (
                <>
                  <PageHeading
                    title="Activity"
                    detail={read ? "All read" : "1 unread"}
                  />
                  <Pressable
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      editorial.group,
                      pressed && { opacity: 0.85 },
                    ]}
                    onPress={() => {
                      setRead(true);
                      open("1042");
                    }}
                  >
                    <Text style={editorial.light}>
                      {read ? "Read" : "Unread"} · Assignment
                    </Text>
                    <Text style={editorial.lead}>
                      Where is my replacement order?
                    </Text>
                    <Text style={editorial.light}>
                      Assigned to you · #1042 →
                    </Text>
                  </Pressable>
                </>
              )}
            </>
          )}
        </ScrollView>
        {!active && <BottomNav active={tab} select={setTab}/>}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      {apiOrigin !== undefined ? <SafeAreaView style={[s.screen,{backgroundColor:"white"}]}><WorkspaceAccount origin={apiOrigin === "same-origin" ? "" : apiOrigin} /></SafeAreaView> : <Desk />}
    </SafeAreaProvider>
  );
}

const s = StyleSheet.create({
  listHeading: { fontFamily: serif, fontSize: 26, color: "#322636" },
  ticketList: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderColor: "#E4DBE1",
    overflow: "hidden",
  },
  ticketRow: { paddingVertical: 15, gap: 7 },
  divider: { borderTopWidth: 1, borderColor: "#EDE7EA" },
  pressed: { backgroundColor: "#F3ECFC" },
  ticketTop: { flexDirection: "row", justifyContent: "space-between", gap: 10 },
  queue: { color: "#635074", fontSize: 13, fontWeight: "600" },
  person: { flexDirection: "row", alignItems: "center", gap: 8 },
  avatar: {
    backgroundColor: "#F1EAF6",
    color: "#635074",
    padding: 4,
    borderRadius: 7,
    overflow: "hidden",
    fontWeight: "700",
    fontSize: 11,
  },
  screen: {
    flex: 1,
    backgroundColor: "#FAF8F6",
    ...Platform.select({
      web: { width: "100%", maxWidth: 520, alignSelf: "center" },
    }),
  },
  flex: { flex: 1 },
  brand: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: 18,
    borderBottomWidth: 1,
    borderColor: "#DFD9DF",
  },
  badge: { color: "#554263", fontSize: 13 },
  content: { padding: 20, gap: 14, paddingBottom: 36 },
  title: {
    fontSize: 32,
    fontFamily: serif,
    letterSpacing: -1,
    color: "#282028",
  },
  meta: { fontSize: 14, color: "#625565" },
  body: { fontSize: 16, lineHeight: 24, color: "#393039" },
  subject: { fontSize: 19, fontWeight: "600", color: "#2B222D" },
  card: {
    padding: 18,
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#E3DDE3",
    backgroundColor: "white",
  },
  note: { backgroundColor: "#FFF4D9" },
  input: {
    backgroundColor: "white",
    borderColor: "#BDB4C2",
    borderWidth: 1,
    padding: 13,
    borderRadius: 12,
    color: "#201921",
    fontSize: 16,
  },
  composer: { minHeight: 90, textAlignVertical: "top" },
  replyPanel: {
    padding: 14,
    gap: 12,
    borderRadius: 18,
    backgroundColor: "#F1EAF2",
  },
  row: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  action: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 16,
    alignSelf: "flex-start",
    backgroundColor: "#EEE9EF",
  },
  selected: { backgroundColor: "#D5C0FF" },
  actionText: { fontWeight: "600", color: "#302438", fontSize: 15 },
});
