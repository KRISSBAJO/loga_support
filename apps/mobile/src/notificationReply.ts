import { ApiError } from "./agentApi";
import type { NotificationResponse } from "expo-notifications";

export function notificationReply(response: NotificationResponse) {
  if (response.actionIdentifier !== "reply" || response.notification.request.content.categoryIdentifier !== "reply") return;
  const id = response.notification.request.content.data?.activity_id;
  const body = response.userText?.trim();
  if (typeof id !== "string" || !/^\d{1,18}$/.test(id) || !body || body.length > 10000) return;
  return { id, body };
}

// Persist only activity IDs. Reserve before sending because a connection can drop after the write.
let pending = Promise.resolve();
export function reserveReply(id: string, read: () => Promise<string | null>, write: (value: string) => Promise<void>) {
  const work = pending.then(async () => {
    const ids: string[] = JSON.parse(await read() ?? "[]");
    if (ids.includes(id)) return false;
    await write(JSON.stringify([...ids.slice(-63), id]));
    return true;
  });
  pending = work.then(() => {}, () => {});
  return work;
}

export async function sendNotificationReply(send: () => Promise<unknown>) {
  try {
    await send();
    return "sent";
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.code === "reply_in_desk") return "desk";
    throw error;
  }
}
