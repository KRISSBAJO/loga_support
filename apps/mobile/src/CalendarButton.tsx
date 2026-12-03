import {RelayLoading} from "./RelayLoading";
import React from "react";
import {Pressable,Text,StyleSheet} from "react-native";
import type {CalendarItem,CalendarOnCall} from "./calendarData";
const {button,buttonText}=StyleSheet.create({button:{minHeight:44,paddingHorizontal:12,alignItems:"center",justifyContent:"center",borderRadius:13,backgroundColor:"#F4F1F5"},buttonText:{color:"#4A3958",fontWeight:"600"}});
export type Selection = {item:CalendarItem} | {turn:CalendarOnCall};
export function CalendarButton({label,press,active=false,disabled=false,pending}:{label:string;press:()=>void;active?:boolean;disabled?:boolean;pending?:string}) {
  return <Pressable accessibilityRole="button" accessibilityState={{disabled,selected:active}} disabled={disabled} onPress={press} style={[button,active && {backgroundColor:"#554065"},disabled && {opacity:0.5}]}>{pending?<RelayLoading size="inline" inverse={active} label={pending}/>:<Text style={[buttonText,active && {color:"white"}]}>{label}</Text>}</Pressable>;
}

