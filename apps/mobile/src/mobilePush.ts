import { Platform } from "react-native";
import { ApiError, request, type Profile } from "./agentApi";
import { resolvePushTap } from "./resolvePushTap";
import { agentClient, type Route } from "./liveData";
import app from "../app.json";

const key = "logarelay.push.registration";
type Device = { origin: string; membership: string; id: string };
async function savedDevice(): Promise<Device | undefined> {
  const store = await import("expo-secure-store");
  const value = await store.getItemAsync(key);
  return value ? JSON.parse(value) : undefined;
}

// Serialize registration, token refresh and sign-out so a late refresh cannot re-enroll a signed-out phone.
let deviceWork = Promise.resolve();
function withDeviceLock(work: () => Promise<void>) {
  const next = deviceWork.then(work);
  deviceWork = next.catch(() => {});
  return next;
}
const preferenceKey = (profile: Profile) => "logarelay.push.allow." + profile.membership_id;

export async function phonePushEnabled(origin:string, membership:string, signal:AbortSignal) {
  await deviceWork;
  const settings = await request<{devices:{id:string}[]}>(origin,"staff/notifications/settings",signal);
  if (!settings) throw new Error("Notification settings are unavailable.");
  const device = await savedDevice();
  if (!device || device.origin !== origin || device.membership !== membership ||
      !settings.devices.some(row => row.id === device.id)) return false;
  return (await (await import("expo-notifications")).getPermissionsAsync()).granted;
}

export function enablePush(origin: string, profile: Profile, signal: AbortSignal) {
  return withDeviceLock(() => register(origin,profile,signal,true));
}

async function register(origin:string, profile:Profile, signal:AbortSignal, prompt:boolean, deviceToken?:import("expo-notifications").DevicePushToken) {
  const store = await import("expo-secure-store");
  if (signal.aborted || (!prompt && await store.getItemAsync(preferenceKey(profile)) !== origin)) return;
  // Check service availability before using the one-time iOS permission prompt.
  try {
    await request(origin, "staff/notifications/settings", signal);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) throw new Error("Phone notifications are not available on this workspace yet.");
    throw error;
  }
  const prior = await savedDevice();
  if (prior && (prior.origin !== origin || prior.membership !== profile.membership_id)) {
    throw new Error("Sign in to the previously registered account and disable phone notifications first.");
  }
  const notifications = await import("expo-notifications");
  if (Platform.OS === "android") {
    await notifications.setNotificationChannelAsync("default", {name:"Notifications", importance:notifications.AndroidImportance.DEFAULT});
    await notifications.setNotificationChannelAsync("urgent", {name:"Urgent", importance:notifications.AndroidImportance.HIGH});
  }
  let permission = await notifications.getPermissionsAsync();
  if (prompt && !permission.granted && permission.canAskAgain) permission = await notifications.requestPermissionsAsync();
  if (!permission.granted) throw new Error("Allow notifications in your phone settings to receive mentions.");
  const {data:token} = await notifications.getExpoPushTokenAsync({projectId:app.expo.extra.eas.projectId,devicePushToken:deviceToken});
  const device = await request<{id:string}>(origin, "staff/devices", signal, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({kind:"expo",token,label:Platform.OS === "ios" ? "iPhone" : "Android"}),
  });
  if (!device?.id) throw new Error("The workspace did not confirm registration.");
  await store.setItemAsync(key, JSON.stringify({origin,membership:profile.membership_id,id:device.id}));
  await store.setItemAsync(preferenceKey(profile),origin);
  if (prior && prior.id !== device.id) await request(origin,"staff/devices/"+encodeURIComponent(prior.id),signal,{method:"DELETE"});
}

export function disablePush(origin:string, membership:string, signal:AbortSignal, signingOut=false) {
  return withDeviceLock(async () => {
  if (Platform.OS === "web") return;
  const store = await import("expo-secure-store");
  if (!signingOut) await store.deleteItemAsync("logarelay.push.allow." + membership);
  const device = await savedDevice();
  if (!device || device.origin !== origin || device.membership !== membership) return;
  await request(origin,"staff/devices/"+encodeURIComponent(device.id),signal,{method:"DELETE"});
  await store.deleteItemAsync(key);
  });
}

export async function listenForPush(origin:string, profile:Profile, signal:AbortSignal, open:(route:Route)=>void) {
  if (Platform.OS === "web" || signal.aborted) return;
  const notifications = await import("expo-notifications");
  if (signal.aborted) return;
  const refresh = (token?:import("expo-notifications").DevicePushToken) =>
    withDeviceLock(() => register(origin,profile,signal,false,token)).catch(() => {});
  void refresh();
  const tokens = notifications.addPushTokenListener(token => { void refresh(token); });
  signal.addEventListener("abort",()=>tokens.remove(),{once:true});
  const seen = new Set<string>();
  async function tapped(response: import("expo-notifications").NotificationResponse | null) {
    if (!response || response.actionIdentifier !== notifications.DEFAULT_ACTION_IDENTIFIER || signal.aborted) return;
    const message = response.notification.request;
    if (seen.has(message.identifier)) return;
    seen.add(message.identifier);
    let navigated = false;
    try {
      const device = await savedDevice();
      if (signal.aborted || !device || device.origin !== origin || device.membership !== profile.membership_id) return;
      const client = agentClient(origin,profile.desk,signal);
      const target = await resolvePushTap(message.content.data?.tag, cursor =>
        client.read("activity?limit=100" + (cursor ? "&before=" + encodeURIComponent(cursor) : "")));
      if (!signal.aborted) {
        if (target.activityId) {
          try { await request(origin,"staff/notifications/opened",signal,{
            method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({activity_id:target.activityId}),
          }); } catch (error) {
            if (!signal.aborted) { open(target.route); navigated = true; }
            throw error;
          }
        }
        if (signal.aborted) return;
        open(target.route);
        navigated = true;
        if (notifications.getLastNotificationResponse()?.notification.request.identifier === message.identifier) notifications.clearLastNotificationResponse();
      }
    } catch {
      seen.delete(message.identifier);
      if (!signal.aborted && !navigated) open({screen:"Activity"});
    }
  }
  const sub = notifications.addNotificationResponseReceivedListener(response=>{void tapped(response);});
  signal.addEventListener("abort",()=>sub.remove(),{once:true});
  void tapped(notifications.getLastNotificationResponse());
}
