import React from "react";
import {KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View} from "react-native";
import {serif} from "./Editorial";

export function Sheet({title,visible,close,children,footer}:{footer?:React.ReactNode;title:string;visible:boolean;close:()=>void;children:React.ReactNode}){
  return <Modal transparent visible={visible} animationType="slide" onRequestClose={close}>
    <KeyboardAvoidingView style={s.overlay} behavior={Platform.OS==="ios"?"padding":undefined}>
      <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill}/>
      <View accessibilityViewIsModal style={s.sheet}>
        <View style={s.handle}/>
        <View style={s.head}><Text accessibilityRole="header" style={s.sheetTitle}>{title}</Text><IconButton icon="close" label="Close" press={close}/></View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={s.sheetBody}>{children}</ScrollView>
        {footer && <View style={s.footer}>{footer}</View>}
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}
export function IconButton({icon,label,press}:{icon:"more"|"add"|"close"|"search";label:string;press:()=>void}){
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={press} style={({pressed})=>[s.iconButton,pressed&&s.pressed]}>
    {icon==="more"?<View style={s.dots}>{[0,1,2].map(n=><View key={n} style={s.dot}/>)}</View>:icon==="search"?<View style={s.lens}><View style={s.stem}/></View>:<Text style={s.glyph}>{icon==="add"?"+":"×"}</Text>}
  </Pressable>;
}
export function FeedHeader({title,children}:{title:string;children?:React.ReactNode}){
  return <View style={s.head}><Text accessibilityRole="header" style={s.heading}>{title}</Text>{children}</View>;
}
export function Tabs<T extends string>({items,value,select}:{items:Record<T,string>;value:T;select:(key:T)=>void}){
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabs}>{(Object.keys(items) as T[]).map(key=><Pressable accessibilityRole="tab" accessibilityState={{selected:key===value}} key={key} onPress={()=>{if(key!==value)select(key);}} style={[s.tab,key===value&&s.selectedTab]}><Text style={[s.tabText,key===value&&s.selectedText]}>{items[key]}</Text></Pressable>)}</ScrollView>;
}
export function Avatar({name}:{name:string}){
  const initials=name.trim().split(/\s+/).slice(0,2).map(w=>w[0]).join("").toUpperCase();
  return <View accessible={false} style={s.avatar}><Text style={s.initials}>{initials||"#"}</Text></View>;
}
export const s=StyleSheet.create({
  overlay:{flex:1,backgroundColor:"rgba(35,29,37,0.32)",justifyContent:"flex-end"},
  sheet:{maxHeight:"86%",backgroundColor:"white",borderTopLeftRadius:24,borderTopRightRadius:24,paddingHorizontal:22,paddingTop:8,paddingBottom:26},
  handle:{width:34,height:4,borderRadius:3,backgroundColor:"#dbd7dc",alignSelf:"center",marginBottom:6},
  sheetBody:{gap:8,paddingVertical:12,paddingBottom:18},
  footer:{paddingTop:10,borderTopWidth:StyleSheet.hairlineWidth,borderColor:"#DFDFE3"},
  sheetTitle:{fontSize:20,fontWeight:"600",flex:1,color:"#272329"},
  head:{flexDirection:"row",alignItems:"center",gap:4},
  heading:{flex:1,fontFamily:serif,fontSize:34,lineHeight:42,letterSpacing:-1.1,color:"#272329"},
  iconButton:{minWidth:44,minHeight:44,alignItems:"center",justifyContent:"center"},
  dots:{flexDirection:"row",gap:3},dot:{width:4,height:4,borderRadius:2,backgroundColor:"#49434d"},
  glyph:{fontSize:26,color:"#49434d",fontWeight:"400"},pressed:{opacity:0.6},
  lens:{width:15,height:15,borderWidth:2,borderColor:"#6c587f",borderRadius:9,marginRight:4,marginBottom:4},
  stem:{position:"absolute",height:2,width:8,backgroundColor:"#6c587f",bottom:-3,right:-6,transform:[{rotate:"45deg"}]},
  tabs:{flexGrow:1,gap:16,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#dedade"},
  tab:{minHeight:44,justifyContent:"center",borderBottomWidth:2,borderColor:"transparent"},
  selectedTab:{borderColor:"#876ca4"},tabText:{fontSize:14,fontWeight:"500",color:"#655e67"},selectedText:{color:"#312738",fontWeight:"700"},
  avatar:{width:34,height:34,borderRadius:17,backgroundColor:"#eee9ef",alignItems:"center",justifyContent:"center"},
  initials:{fontSize:12,fontWeight:"700",color:"#57495d"},
  feedRow:{paddingVertical:14,borderBottomWidth:StyleSheet.hairlineWidth,borderColor:"#dedade",flexDirection:"row",alignItems:"flex-start",gap:11},
  content:{flex:1,minWidth:0,gap:4},between:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:8},
  title:{fontSize:16,lineHeight:21,color:"#282429",fontWeight:"600",flexShrink:1},
  detail:{fontSize:14,lineHeight:20,color:"#665f68"},time:{fontSize:12,color:"#706871"},
  marker:{width:7,height:7,borderRadius:4,backgroundColor:"#896baf"},
  channelMark:{width:34,height:34,borderRadius:10,alignItems:"center",justifyContent:"center",backgroundColor:"#eeebef"},
  hash:{color:"#5e5365",fontSize:20},count:{fontWeight:"700",color:"#674c80",fontSize:13},
  empty:{paddingVertical:32,fontSize:16,color:"#69636b",textAlign:"center"}
});
