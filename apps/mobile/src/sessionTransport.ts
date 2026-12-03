// Web uses the HTTP-only session cookie. Metro resolves the native file on devices.
export const nativeSession = false;
export async function sessionToken(_origin:string):Promise<string|null> { return null; }
export async function saveToken(_origin:string,_token:string) {}
export async function forgetToken(_origin:string,_expected:string) {}
export function onSessionExpired(_callback:()=>void) { return () => {}; }
