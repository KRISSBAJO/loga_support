export function channelLabel(channel:{name:string;label?:string;kind?:string}) {
  if(channel.label) return channel.label;
  if(channel.kind==="direct" || channel.name.startsWith("dm-")) return "Direct conversation";
  return channel.name;
}
