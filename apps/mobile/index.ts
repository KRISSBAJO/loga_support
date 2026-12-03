import { registerRootComponent } from 'expo';
import App from './App';

const origin=process.env.EXPO_PUBLIC_AGENT_API_ORIGIN?.replace(/\/$/,"");
if(origin) {
  void import("./src/mobilePush").then(push=>push.listenForNotificationActions(origin)).catch(()=>{});
}
registerRootComponent(App);
