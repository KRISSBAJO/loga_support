import test from "node:test";
import assert from "node:assert/strict";
import type { NotificationResponse } from "expo-notifications";
import { notificationReply, reserveReply, sendNotificationReply } from "../src/notificationReply";

function response(id: unknown, text: string, category = "reply", action = "reply") {
  return {actionIdentifier:action,userText:text,notification:{request:{content:{
    categoryIdentifier:category,data:{activity_id:id,url:"/customer/ignored"},
  }}}} as NotificationResponse;
}

test("quick reply uses only a valid team action and its server activity ID", () => {
  assert.deepEqual(notificationReply(response("27"," On it ")),{id:"27",body:"On it"});
  for (const invalid of [response("../27","Hi"),response(27,"Hi"),response("27","  "),
    response("27","a".repeat(10001)),response("27","Hi","alert"),response("27","Hi","reply","open")])
    assert.equal(notificationReply(invalid),undefined);
});

test("duplicate callbacks share one reservation and a later launch sees the saved attempt", async () => {
  let saved: string | null = null;
  const reserve = () => reserveReply("42",async()=>saved,async value=>{saved=value;});
  assert.deepEqual(await Promise.all([reserve(),reserve()]),[true,false]);
  assert.equal(await reserve(),false);
  assert.equal(saved,'["42"]');
});

test("confirmed creation completes and only reply_in_desk offers a desk reply", async () => {
  const { ApiError } = await import("../src/agentApi");
  assert.equal(await sendNotificationReply(async()=>({type:"post",id:"21"})), "sent");
  assert.equal(await sendNotificationReply(async()=>{throw new ApiError(409,"desk","reply_in_desk");}), "desk");
  await assert.rejects(sendNotificationReply(async()=>{throw new ApiError(409,"conflict","other");}));
});
