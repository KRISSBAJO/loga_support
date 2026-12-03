import * as Store from "expo-secure-store";
export const nativeSession = true;
const key = "logarelay.staff.session";
const listeners = new Set<() => void>();
let pending = Promise.resolve();

function serialize<T>(work:()=>Promise<T>) {
  const result = pending.then(work);
  pending = result.then(()=>{},()=>{});
  return result;
}
async function current(origin:string):Promise<string|null> {
  const raw = await Store.getItemAsync(key);
  if (!raw) return null;
  const session = JSON.parse(raw);
  return session.origin === origin ? session.token : null;
}
export function sessionToken(origin:string) { return serialize(()=>current(origin)); }
export function saveToken(origin:string,token:string) {
  if (!token.startsWith("lxp_st_")) throw new Error("Invalid workspace session.");
  return serialize(()=>Store.setItemAsync(key,JSON.stringify({origin,token})));
}
export function forgetToken(origin:string,expected:string) {
  return serialize(async ()=>{
    if (await current(origin) !== expected) return;
    await Store.deleteItemAsync(key);
    listeners.forEach(callback=>callback());
  });
}
export function onSessionExpired(callback:()=>void) {
  listeners.add(callback);
  return ()=>{ listeners.delete(callback); };
}
