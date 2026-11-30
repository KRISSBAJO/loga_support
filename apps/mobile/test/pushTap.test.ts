import assert from "node:assert/strict";
import test from "node:test";
import { resolvePushTap } from "../src/resolvePushTap";

const mention = {id:"82", accessible:true, where:{type:"channel" as const, channel_name:"support", thread_id:"71", post_id:"80"}};
test("cold or warm tap resolves its authorized Activity item, including later pages", async () => {
  const pages: (string | undefined)[] = [];
  const result = await resolvePushTap("activity-82", async cursor => {
    pages.push(cursor);
    return cursor ? {items:[mention]} : {items:[], next:"95"};
  });
  assert.deepEqual(pages,[undefined,"95"]);
  assert.deepEqual(result,{route:{screen:"Thread",id:"71",channel:"support",focus:"80"},activityId:"82"});
});
test("revoked access opens Activity without exposing the post", async () => {
  const result = await resolvePushTap("activity-82", async()=>({items:[{...mention,accessible:false}]}));
  assert.deepEqual(result.route,{screen:"Activity"});
});
test("unrelated push data never becomes a route or acknowledgment", async () => {
  for (const tag of ["test",undefined,"https://example.com","activity-invalid"]) {
    assert.deepEqual(await resolvePushTap(tag,async()=>assert.fail()),{route:{screen:"Activity"}});
  }
});
test("a missing record with a repeated cursor stops without acknowledgment", async () => {
  assert.deepEqual(await resolvePushTap("activity-1",async()=>({items:[],next:"95"})),{route:{screen:"Activity"}});
});
