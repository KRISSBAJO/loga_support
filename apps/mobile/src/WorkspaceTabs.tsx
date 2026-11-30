import React, { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { PageHeading, styles as editorial } from "./Editorial";

const samples = [
  {
    name: "Support",
    topic: "Customer conversations and handoffs",
    message:
      "The replacement order is with Fulfillment. Please keep the customer updated here.",
  },
  {
    name: "IT support",
    topic: "Internal requests and access",
    message: "Reporting access requests are ready for review.",
  },
];

type Posts = Record<string, string[]>;
export function ChannelsScreen({
  posts,
  setPosts,
}: {
  posts: Posts;
  setPosts: React.Dispatch<React.SetStateAction<Posts>>;
}) {
  const [current, setCurrent] = useState<string>();
  const [draft, setDraft] = useState("");
  const channel = samples.find((c) => c.name === current);
  if (channel)
    return (
      <View style={s.page}>
        <Pressable
          accessibilityRole="button"
          style={s.button}
          onPress={() => {
            setCurrent(undefined);
            setDraft("");
          }}
        >
          <Text>‹ Channels</Text>
        </Pressable>
        <PageHeading title={channel.name} detail="Team channel" />
        <Text style={s.detail}>{channel.topic}</Text>
        <View style={s.card}>
          <Text style={s.label}>Team update</Text>
          <Text style={s.message}>{channel.message}</Text>
        </View>
        {(posts[channel.name] ?? []).map((post, i) => (
          <View key={i} style={s.card}>
            <Text style={s.label}>You</Text>
            <Text style={s.message}>{post}</Text>
          </View>
        ))}
        <TextInput
          accessibilityLabel="Channel message"
          multiline
          placeholder="Message this demo channel"
          style={s.card}
          value={draft}
          onChangeText={setDraft}
        />
        <Pressable
          accessibilityRole="button"
          disabled={!draft.trim()}
          style={[s.button, !draft.trim() && { opacity: 0.5 }]}
          onPress={() => {
            setPosts((p) => ({
              ...p,
              [channel.name]: [...(p[channel.name] ?? []), draft.trim()],
            }));
            setDraft("");
          }}
        >
          <Text>Post demo message</Text>
        </Pressable>
      </View>
    );
  return (
    <View style={s.page}>
      <PageHeading
        title="Channels"
        detail={samples.length + " team channels"}
      />
      {samples.map((c) => (
        <Pressable
          key={c.name}
          accessibilityRole="button"
          style={({ pressed }) => [
            editorial.listRow,
            pressed && { opacity: 0.7 },
          ]}
          onPress={() => setCurrent(c.name)}
        >
          <View style={editorial.tile}>
            <Text style={editorial.hash}>#</Text>
          </View>
          <View style={editorial.grow}>
            <Text style={s.label}>{c.name}</Text>
            <Text style={s.detail}>{c.topic}</Text>
          </View>
          <Text style={editorial.chevron}>›</Text>
        </Pressable>
      ))}
    </View>
  );
}

export function AccountScreen() {
  const [directory, setDirectory] = useState(false);
  return (
    <View style={s.page}>
      <PageHeading title="Account" />
      <View style={editorial.group}>
        <Text style={editorial.light}>Workspace</Text>
        <Text style={editorial.lead}>Demo workspace</Text>
      </View>
      <View style={s.accountRow}>
        <Text style={s.detail}>Role</Text>
        <Text style={s.label}>Support agent</Text>
      </View>
      <Text style={s.detail}>
        You’re exploring sample data. A live account is not connected.
      </Text>
      <Pressable accessibilityRole="button" accessibilityState={{expanded:directory}} style={s.button} onPress={() => setDirectory(!directory)}><Text>People and teams</Text></Pressable>
      {directory && <View style={s.card}><Text style={s.label}>Sample directory</Text>{samples.map(channel => <View key={channel.name}><Text style={s.label}>{channel.name}</Text><Text style={s.detail}>{channel.topic}</Text></View>)}</View>}
    </View>
  );
}
const s = StyleSheet.create({
  page: { gap: 14 },
  accountRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: "#D5CBD2",
  },
  message: { fontSize: 16, lineHeight: 24, color: "#332630" },
  label: { fontSize: 17, fontWeight: "600", color: "#322637" },
  detail: { fontSize: 14, color: "#635765", lineHeight: 21 },
  card: {
    padding: 16,
    gap: 7,
    backgroundColor: "#FFFEFC",
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "#E6DFE3",
  },
  button: {
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
    paddingHorizontal: 15,
    borderRadius: 16,
    backgroundColor: "#EADDF4",
  },
});
