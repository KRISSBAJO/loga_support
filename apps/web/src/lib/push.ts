import { api } from "./api.ts";

// Notifications in this browser, for when the desk is closed or behind
// another window. The browser asks the person once; after that this browser
// is one of the places they can be reached, until they remove it.

const REMEMBERED = "relay.push.device";

/** Whether this browser can do it at all. On an iPhone, only once the desk has been added to the home screen. */
export const pushSupported = (): boolean => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** "granted", "denied" (the person said no, and only they can undo it in the browser's settings), or "default". */
export const pushPermission = (): NotificationPermission => (pushSupported() ? Notification.permission : "denied");

/** The device this browser was registered as, if it was. */
export const thisDevice = (): string | null => window.localStorage.getItem(REMEMBERED);

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const text = atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "="));
  const bytes = new Uint8Array(new ArrayBuffer(text.length));
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

/** "Chrome on Windows": enough to tell one's own devices apart. */
function describeBrowser(): string {
  const agent = navigator.userAgent;
  const browser = /Edg\//.test(agent) ? "Edge" : /OPR\//.test(agent) ? "Opera" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "Browser";
  const system = /Windows/.test(agent) ? "Windows" : /Android/.test(agent) ? "Android" : /iPhone|iPad/.test(agent) ? "iOS" : /Mac OS X/.test(agent) ? "Mac" : /Linux/.test(agent) ? "Linux" : "";
  return system ? `${browser} on ${system}` : browser;
}

export class PushRefused extends Error {}

/** Asks the person, subscribes this browser and tells the server where to reach it. Call from a click. */
export async function enablePush(publicKey: string): Promise<string> {
  if (!pushSupported()) throw new PushRefused("This browser cannot show notifications from a website.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new PushRefused(permission === "denied" ? "Notifications are blocked for this site. Allow them in the browser's site settings, then try again." : "Nothing was turned on.");
  const registration = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  // A subscription made with other keys (the server's were changed) cannot be used: start again.
  const existing = await registration.pushManager.getSubscription();
  let subscription = existing;
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }).catch(async (error: unknown) => {
      if (!existing) throw error;
      await existing.unsubscribe();
      return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
    });
  }
  const json = subscription.toJSON();
  if (!json.endpoint || !json.keys?.p256dh || !json.keys.auth) throw new PushRefused("The browser did not give a complete subscription.");
  const made = await api.addDevice({ kind: "web", subscription: { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } }, label: describeBrowser() });
  window.localStorage.setItem(REMEMBERED, made.id);
  return made.id;
}

/** Stops this browser being somewhere to reach, here and on the server. */
export async function disablePush(deviceId: string): Promise<void> {
  await api.removeDevice(deviceId);
  if (thisDevice() !== deviceId) return;
  window.localStorage.removeItem(REMEMBERED);
  if (!pushSupported()) return;
  const registration = await navigator.serviceWorker.getRegistration("/sw.js");
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe().catch(() => undefined);
}
