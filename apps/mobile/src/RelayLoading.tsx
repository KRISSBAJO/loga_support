import React,{useEffect,useRef,useState} from "react";
import {AccessibilityInfo,Animated,Easing,Platform,StyleSheet,Text,View} from "react-native";

const pieces=[require("../assets/loading/piece-0.png"),require("../assets/loading/piece-1.png"),require("../assets/loading/piece-2.png")];
type Size="page"|"block"|"inline";

export function RelayLoading({label="Loading workspace",size="block",compact=false,inverse=false}:{label?:string;size?:Size;compact?:boolean;inverse?:boolean}){
  const phase=useRef(new Animated.Value(0)).current;
  const [moving,setMoving]=useState(false);
  useEffect(()=>{
    let active=true,changed=false;
    const sub=AccessibilityInfo.addEventListener("reduceMotionChanged",reduce=>{changed=true;setMoving(!reduce);});
    AccessibilityInfo.isReduceMotionEnabled().then(reduce=>{if(active&&!changed)setMoving(!reduce);}).catch(()=>{});
    return ()=>{active=false;sub.remove();};
  },[]);
  useEffect(()=>{
    if(!moving)return;
    phase.setValue(0);
    const loop=Animated.loop(Animated.timing(phase,{toValue:1,duration:1350,easing:Easing.linear,useNativeDriver:Platform.OS!=="web",isInteraction:false}));
    loop.start();
    return ()=>loop.stop();
  },[moving,phase]);
  const page=size==="page",inline=size==="inline",tile=page?64:44,mark=inline?16:tile/2,track=page?112:64;
  return <View accessible accessibilityRole="progressbar" accessibilityLabel={label} accessibilityState={{busy:true}} style={page?s.page:inline?s.inline:s.block}>
    <View style={inline?undefined:{width:tile,height:tile,borderRadius:page?18:12,backgroundColor:"#201D24",alignItems:"center",justifyContent:"center"}}>
      {moving&&!inline && <Animated.View style={[StyleSheet.absoluteFill,{borderRadius:page?18:12,backgroundColor:"#C4A7FF",zIndex:-1,opacity:phase.interpolate({inputRange:[0,.6,1],outputRange:[.5,0,0]}),transform:[{scale:phase.interpolate({inputRange:[0,.6,1],outputRange:[1,1.3,1.3]})}]}]}/>}
      <View style={{width:mark,height:mark}}>{pieces.map((source,i)=>{
        const delay=i*.163;
        return <Animated.Image accessible={false} key={i} source={source} style={{position:"absolute",width:mark,height:mark,tintColor:inline&&!inverse?"#615768":"white",opacity:moving?phase.interpolate({inputRange:i?[0,delay,delay+.18,delay+.46,1]:[0,.18,.46,1],outputRange:i?[.28,.28,1,1,.28]:[.28,1,1,.28]}):1}}/>;
      })}</View>
    </View>
    {page && <Text style={s.brand}>LogaRelay</Text>}
    {!inline && moving && <View style={{width:track,height:page?4:3,marginTop:page?16:12,borderRadius:4,overflow:"hidden",backgroundColor:"#E7E2E9"}}><Animated.View style={{width:track*.4,height:"100%",borderRadius:4,backgroundColor:"#C4A7FF",transform:[{translateX:phase.interpolate({inputRange:[0,1],outputRange:[-track*.44,track*1.04]})}]}}/></View>}
    {!compact && <Text style={[s.label,inverse && {color:"white"},!inline && {marginTop:page?12:8,fontSize:page?14:12}]}>{label}</Text>}
  </View>;
}
const s=StyleSheet.create({
  page:{flex:1,minHeight:240,alignItems:"center",justifyContent:"center",backgroundColor:"#FFF"},
  block:{backgroundColor:"#FFFFFF",alignItems:"center",justifyContent:"center",paddingVertical:40},
  inline:{flexDirection:"row",alignItems:"center",gap:8,flexShrink:1},
  brand:{marginTop:16,fontSize:18,fontWeight:"700",letterSpacing:-.9,color:"#211F24"},
  label:{fontSize:14,color:"#68616B",textAlign:"center",flexShrink:1}
});
