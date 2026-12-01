import { createCipheriv, createDecipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign } from "node:crypto";

// Push to a person's devices: a browser, through its maker's push service
// (the Web Push standard), or the mobile app, through Expo.
//
// What goes to a browser is encrypted here so that only that browser can read
// it: the push service in between carries it and cannot. The mobile route is
// not encrypted end to end, which is one reason a notification never carries
// what a customer wrote.

export interface PushMessage {
  title: string;
  /** Where opening it leads. */
  url: string;
  /** Messages with the same tag replace one another on the device instead of piling up. */
  tag: string;
  urgent?: boolean;
  /** How many unread lines the person has, for the app icon's badge. Filled in when sent. */
  badge?: number;
  /** An alert that can be acknowledged from the notification itself. */
  alertId?: string;
  /** The Activity line this is about, when it can be answered from the notification itself. */
  replyTo?: string;
}

/** The buttons a phone shows on a notification. The app registers a category of this name with an "acknowledge" action. */
export const ALERT_CATEGORY = "alert";
/** A notification with a text box: the app registers a category of this name with a "reply" action that takes text. */
export const REPLY_CATEGORY = "reply";

export type PushOutcome = { ok: true } | { ok: false; error: string; gone: boolean };

// ---- Keys ---------------------------------------------------------------------------------

export interface VapidKeys {
  /** The public key as browsers are given it: 65 bytes, base64url. */
  publicKey: string;
  /** The private scalar: 32 bytes, base64url. */
  privateKey: string;
  /** Who to contact about pushes sent with these keys: a mailto: or https: address. */
  subject: string;
}

const b64u = (data: Buffer) => data.toString("base64url");
const from64 = (text: string) => Buffer.from(text, "base64url");

/** A new pair of keys for one environment. Made once; changing them invalidates every browser's subscription. */
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = pair.privateKey.export({ format: "jwk" });
  return { publicKey: b64u(Buffer.concat([Buffer.from([4]), from64(jwk.x!), from64(jwk.y!)])), privateKey: jwk.d! };
}

/** The keys from the environment, or null when push is not set up. */
export function vapidFromEnv(env: NodeJS.ProcessEnv): VapidKeys | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  if (from64(publicKey).length !== 65 || from64(privateKey).length !== 32) throw new Error("VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not a valid pair. Make new ones with: pnpm push:keys");
  return { publicKey, privateKey, subject: env.VAPID_SUBJECT?.trim() || "mailto:support@localhost" };
}

/** The signed statement a push service asks for: that this server, and no other, is the one sending. */
function vapidHeader(keys: VapidKeys, endpoint: string): string {
  const point = from64(keys.publicKey);
  const key = createPrivateKey({ key: { kty: "EC", crv: "P-256", d: keys.privateKey, x: b64u(point.subarray(1, 33)), y: b64u(point.subarray(33, 65)) }, format: "jwk" });
  const part = (value: object) => b64u(Buffer.from(JSON.stringify(value)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: keys.subject })}`;
  const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u(signature)}, k=${keys.publicKey}`;
}

// ---- Encrypting for one browser (RFC 8291, aes128gcm) ---------------------------------------

/** The body of a push request: the message, readable only with the browser's own keys. */
export function encryptForBrowser(plaintext: Buffer, p256dh: string, auth: string): Buffer {
  const browserKey = from64(p256dh);
  const ours = createECDH("prime256v1");
  const ourPublic = ours.generateKeys();
  const shared = ours.computeSecret(browserKey);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), browserKey, ourPublic]);
  const material = Buffer.from(hkdfSync("sha256", shared, from64(auth), info, 32));
  const salt = randomBytes(16);
  const contentKey = Buffer.from(hkdfSync("sha256", material, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", material, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", contentKey, nonce);
  // 0x02 marks the end of the one and only record.
  const sealed = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header.writeUInt8(ourPublic.length, 20);
  return Buffer.concat([header, ourPublic, sealed]);
}

// The push services browsers use. A subscription that points anywhere else is
// refused, so nobody can make this server send requests to an address of their choosing.
const PUSH_HOSTS = [/(^|\.)googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === "https:" && !url.username && PUSH_HOSTS.some((host) => host.test(url.hostname));
  } catch {
    return false;
  }
}

export async function sendWebPush(fetchImpl: typeof fetch, keys: VapidKeys, device: { endpoint: string; p256dh: string; auth: string }, message: PushMessage): Promise<PushOutcome> {
  if (!isPushEndpoint(device.endpoint)) return { ok: false, error: "Not a push service this server will send to.", gone: true };
  let response: Response;
  try {
    response = await fetchImpl(device.endpoint, {
      method: "POST",
      headers: {
        authorization: vapidHeader(keys, device.endpoint),
        "content-encoding": "aes128gcm",
        "content-type": "application/octet-stream",
        // How long the push service keeps it for a device that is switched off, and how hard it tries to wake one.
        ttl: String(message.urgent ? 3600 : 12 * 3600),
        urgency: message.urgent ? "high" : "normal",
        topic: createHmac("sha256", "tag").update(message.tag).digest("base64url").slice(0, 32),
      },
      body: new Uint8Array(encryptForBrowser(Buffer.from(JSON.stringify(message)), device.p256dh, device.auth)),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return { ok: false, error: `The push service could not be reached: ${(error as Error).message}`.slice(0, 250), gone: false };
  }
  if (response.status >= 200 && response.status < 300) return { ok: true };
  // The browser has unsubscribed, or the subscription has expired: it will never work again.
  if (response.status === 404 || response.status === 410) return { ok: false, error: "This browser is no longer subscribed.", gone: true };
  if (response.status === 401 || response.status === 403) return { ok: false, error: "The push service refused this server's keys. They may have been changed since this browser subscribed.", gone: response.status === 403 };
  return { ok: false, error: `The push service answered ${response.status}.`, gone: false };
}

// ---- The mobile app, through Expo ---------------------------------------------------------------

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
export const isExpoToken = (token: string) => /^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{10,200}\]$/.test(token);

export async function sendExpoPush(fetchImpl: typeof fetch, apiUrl: string, accessToken: string | null, token: string, message: PushMessage): Promise<PushOutcome> {
  let response: Response;
  try {
    response = await fetchImpl(apiUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
      body: JSON.stringify({
        to: token,
        title: message.title,
        data: { url: message.url, tag: message.tag, ...(message.alertId ? { alert_id: message.alertId } : {}), ...(message.replyTo ? { activity_id: message.replyTo } : {}) },
        sound: "default",
        priority: message.urgent ? "high" : "default",
        channelId: message.urgent ? "urgent" : "default",
        ...(message.badge !== undefined ? { badge: message.badge } : {}),
        ...(message.alertId ? { categoryId: ALERT_CATEGORY } : message.replyTo ? { categoryId: REPLY_CATEGORY } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    return { ok: false, error: `Expo could not be reached: ${(error as Error).message}`.slice(0, 250), gone: false };
  }
  if (!response.ok) return { ok: false, error: `Expo answered ${response.status}.`, gone: false };
  const answer = (await response.json().catch(() => null)) as { data?: { status?: string; message?: string; details?: { error?: string } } } | null;
  const ticket = Array.isArray(answer?.data) ? (answer.data[0] as { status?: string; message?: string; details?: { error?: string } }) : answer?.data;
  if (ticket?.status === "ok") return { ok: true };
  return { ok: false, error: (ticket?.message ?? "Expo refused it.").slice(0, 250), gone: ticket?.details?.error === "DeviceNotRegistered" };
}

/** For tests: reads back what `encryptForBrowser` made, as the browser would, with the browser's own keys. */
export function decryptAsBrowser(body: Buffer, browser: { privateKey: Buffer; publicKey: Buffer; auth: Buffer }): Buffer {
  const salt = body.subarray(0, 16);
  const keyLength = body.readUInt8(20);
  const senderPublic = body.subarray(21, 21 + keyLength);
  const sealed = body.subarray(21 + keyLength);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(browser.privateKey);
  const shared = ecdh.computeSecret(senderPublic);
  const info = Buffer.concat([Buffer.from("WebPush: info\0"), browser.publicKey, senderPublic]);
  const material = Buffer.from(hkdfSync("sha256", shared, browser.auth, info, 32));
  const contentKey = Buffer.from(hkdfSync("sha256", material, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", material, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const decipher = createDecipheriv("aes-128-gcm", contentKey, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const padded = Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]);
  return padded.subarray(0, padded.lastIndexOf(2));
}
