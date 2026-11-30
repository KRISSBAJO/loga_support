import React from "react";
import {Image, Pressable, StyleSheet, View} from "react-native";

export function NotificationBell({unread, open}: {unread: number; open: () => void}) {
  return <Pressable accessibilityRole="button"
    accessibilityLabel={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
    onPress={open} style={({pressed})=>[styles.hit, pressed && styles.pressed]}>
    <View><Image accessible={false} source={require("./notification-bell.png")} style={styles.icon}/>
      {unread > 0 && <View accessible={false} style={styles.dot}/>}
    </View>
  </Pressable>;
}
const styles = StyleSheet.create({
  hit:{width:44,height:44,alignItems:"center",justifyContent:"center",borderRadius:22},
  pressed:{backgroundColor:"#F3F1F4"},icon:{width:24,height:24,tintColor:"#29282B"},
  dot:{position:"absolute",right:1,top:0,width:8,height:8,borderRadius:4,backgroundColor:"#9B78BA",borderWidth:1.5,borderColor:"white"}
});
