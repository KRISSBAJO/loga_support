import React from "react";
import { Image, Text, View } from "react-native";

export function Brand() {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
      <Image accessible={false} source={require("../assets/splash-mark.png")} style={{ width: 29, height: 29 }} />
      <Text style={{ fontSize: 20, fontWeight: "700", letterSpacing: -0.8, color: "#332436" }}>LogaSupport</Text>
    </View>
  );
}
