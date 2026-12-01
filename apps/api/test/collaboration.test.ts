import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, type Pool } from "@logaxp/db";
import { loadConfig, type Config } from "../src/config.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// Channels, threads, mentions and the Activity inbox: who can read what, who
// is told what, and that talking about a request never changes who owns it.
// Needs a migrated database: pnpm db:up && pnpm db:migrate.

loadRootEnv();

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
const unique = () => randomBytes(4).toString("hex");

type Who = "admin" | "tunde" | "eng" | "kemi" | "hr";
interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  cookie: Record<Who, string>;
  id: Record<Who, string>;
}
let config: Config;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let a: Fixture;
let b: Fixture;

type Method = "GET" | "POST" | "PATCH" | "DELETE" | "PUT";
const call = (method: Method, cookie: string, url: string, payload?: object) => app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
const as = (who: Who, fixture = a) => ({
  get: (url: string) => call("GET", fixture.cookie[who], url),
  post: (url: string, payload?: object) => call("POST", fixture.cookie[who], url, payload ?? {}),
  patch: (url: string, payload: object) => call("PATCH", fixture.cookie[who], url, payload),
  delete: (url: string) => call("DELETE", fixture.cookie[who], url),
});
const at = (who: Who, fixture = a) => `@[${who}](member:${fixture.id[who]})`;

interface Item {
  id: string;
  kind: string;
  events: number;
  actors: string[];
  read: boolean;
  accessible: boolean;
  excerpt: string | null;
  where: { type: string; ticket_id?: string; reference?: string; subject?: string; message_id?: string | null; channel_id?: string; channel_name?: string; post_id?: string | null; thread_id?: string | null } | null;
}
/** What is waiting for someone, unless another filter is asked for. */
const inbox = async (who: Who, filter = "unread", fixture = a): Promise<Item[]> => (await as(who, fixture).get(`/v1/agent/activity?filter=${filter}`)).json().items;
const unread = async (who: Who) => (await as(who).get("/v1/agent/activity/unread")).json().unread as number;
const clear = (who: Who) => as(who).post("/v1/agent/activity/read", { all: true });

async function channelNamed(who: Who, name: string, extra: object = {}): Promise<string> {
  const made = await as(who).post("/v1/agent/channels", { name, ...extra });
  assert.equal(made.statusCode, 201, made.body);
  return made.json().id;
}
async function say(who: Who, channelId: string, body: string, extra: object = {}): Promise<string> {
  const posted = await as(who).post(`/v1/agent/channels/${channelId}/posts`, { body, ...extra });
  assert.equal(posted.statusCode, 201, posted.body);
  return posted.json().id;
}
async function ticket(fixture: Fixture, subject: string): Promise<{ id: string; reference: string }> {
  const created = await app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": unique() },
    payload: { customer: { external_user_id: `user-${unique()}`, email: `${unique()}@example.com`, name: "Ada Customer" }, subject, body: "The export fails on release 4.2.1." },
  });
  assert.equal(created.statusCode, 201, created.body);
  return created.json();
}
const owner = async (ticketId: string) => (await ownerPool.query<{ assignee_id: string | null; team_id: string | null }>("SELECT assignee_id, team_id FROM tickets WHERE id = $1", [ticketId])).rows[0]!;

async function provision(label: string): Promise<Fixture> {
  const suffix = unique();
  const slug = `collab-${label}-${suffix}`;
  const people: Who[] = ["admin", "tunde", "eng", "kemi", "hr"];
  const email = (who: Who) => `${who}-${suffix}@collab.test`;
  const apiKey = `lxp_sk_sandbox_${randomBytes(18).toString("base64url")}`;
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Collab ${label}`,
    ticketPrefix: label === "a" ? "COA" : "COB",
    staff: people.map((who) => ({ email: email(who), displayName: who, role: who === "admin" ? ("admin" as const) : ("agent" as const), password: PASSWORD })),
    teams: [
      { name: "Engineering", members: [email("eng")] },
      { name: "General", isFallback: true, members: [email("tunde"), email("kemi")] },
    ],
    application: { name: "App", slug: "app", contextFields: [] },
    sandboxApiKey: apiKey,
    secretsKey: requireEnv("SECRETS_KEY"),
  });
  const cookie = {} as Record<Who, string>;
  const id = {} as Record<Who, string>;
  for (const who of people) {
    const entered = await app.inject({ method: "POST", url: "/v1/staff/sessions", payload: { workspace: slug, email: email(who), password: PASSWORD } });
    assert.equal(entered.statusCode, 204, entered.body);
    cookie[who] = `lxp_staff=${entered.cookies.find((entry) => entry.name === "lxp_staff")!.value}`;
    id[who] = provisioned.memberships[email(who)]!;
  }
  // HR works the employee desk only, so a customer's request is not theirs to see.
  assert.equal((await call("POST", cookie.admin, "/v1/admin/employee-desk/enable")).statusCode, 204);
  assert.equal((await call("PATCH", cookie.admin, `/v1/admin/members/${id.hr}`, { desks: ["employee"] })).statusCode, 204);
  return { ...provisioned, slug, apiKey, cookie, id };
}

before(async () => {
  config = {
    ...loadConfig(),
    rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 },
  };
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(appPool, config);
  a = await provision("a");
  b = await provision("b");
});

after(async () => {
  await app?.close();
  await appPool?.end();
  await ownerPool?.end();
});

describe("channels", () => {
  let open: string;
  let closed: string;

  test("a channel the whole team can read is open to everyone on it, and to nobody in another workspace", async () => {
    open = await channelNamed("tunde", "  #Fulfilment Help ", { topic: "Orders that are stuck" });
    const mine = (await as("tunde").get(`/v1/agent/channels/${open}`)).json();
    assert.deepEqual([mine.name, mine.topic, mine.visibility, mine.my_role], ["fulfilment-help", "Orders that are stuck", "workspace", "owner"]);

    const kemis = (await as("kemi").get("/v1/agent/channels")).json().channels as { id: string; my_role: string | null }[];
    assert.equal(kemis.find((entry) => entry.id === open)!.my_role, null, "she can see it and has not joined");
    assert.equal((await as("kemi").post(`/v1/agent/channels/${open}/join`)).statusCode, 204);
    assert.equal((await as("kemi").get(`/v1/agent/channels/${open}`)).json().my_role, "member");

    assert.equal((await as("tunde", b).get(`/v1/agent/channels/${open}`)).statusCode, 404);
    assert.ok(!(await as("tunde", b).get("/v1/agent/channels")).json().channels.some((entry: { id: string }) => entry.id === open));

    const again = await as("kemi").post("/v1/agent/channels", { name: "fulfilment-help" });
    assert.equal(again.statusCode, 409);
    assert.equal(again.json().error.code, "name_taken");
  });

  test("a private channel does not exist for anyone who is not in it", async () => {
    closed = await channelNamed("tunde", "leadership", { visibility: "private", member_ids: [a.id.eng] });
    assert.equal((await as("eng").get(`/v1/agent/channels/${closed}`)).json().my_role, "member");

    for (const who of ["kemi", "hr"] as const) {
      assert.equal((await as(who).get(`/v1/agent/channels/${closed}`)).statusCode, 404);
      assert.equal((await as(who).get(`/v1/agent/channels/${closed}/posts`)).statusCode, 404);
      assert.equal((await as(who).post(`/v1/agent/channels/${closed}/join`)).statusCode, 404);
      assert.equal((await as(who).post(`/v1/agent/channels/${closed}/posts`, { body: "Let me in" })).statusCode, 404);
      assert.ok(!(await as(who).get("/v1/agent/channels")).json().channels.some((entry: { id: string }) => entry.id === closed));
    }
    // Its name is still taken, though the person asking cannot see by what.
    assert.equal((await as("kemi").post("/v1/agent/channels", { name: "leadership" })).statusCode, 409);
    // An administrator is not in it either, until added.
    assert.equal((await as("admin").get(`/v1/agent/channels/${closed}`)).statusCode, 404);
  });

  test("only its owner or an administrator changes a channel; it always has an owner; archived, it takes no more posts", async () => {
    assert.equal((await as("kemi").patch(`/v1/agent/channels/${open}`, { topic: "Mine now" })).statusCode, 403);
    assert.equal((await as("admin").patch(`/v1/agent/channels/${open}`, { topic: "Stuck orders" })).json().topic, "Stuck orders");
    assert.equal((await as("kemi").post(`/v1/agent/channels/${closed}/members`, { membership_id: a.id.kemi })).statusCode, 404);
    assert.equal((await as("eng").post(`/v1/agent/channels/${closed}/members`, { membership_id: a.id.kemi })).statusCode, 403, "a member of a private channel does not add people");

    // The owner leaves: the longest-standing member takes over.
    const temporary = await channelNamed("tunde", `temp-${unique()}`, { member_ids: [a.id.kemi, a.id.eng] });
    assert.equal((await as("tunde").post(`/v1/agent/channels/${temporary}/leave`)).statusCode, 204);
    const owners = (await as("kemi").get(`/v1/agent/channels/${temporary}`)).json().members.filter((member: { role: string }) => member.role === "owner");
    assert.equal(owners.length, 1);

    assert.ok((await as("admin").patch(`/v1/agent/channels/${temporary}`, { archived: true })).json().archived_at);
    assert.equal((await as("kemi").post(`/v1/agent/channels/${temporary}/posts`, { body: "Anyone?" })).statusCode, 409);
    assert.ok(!(await as("kemi").get("/v1/agent/channels")).json().channels.some((entry: { id: string }) => entry.id === temporary));
  });

  test("posts, threads one level deep, edits, removal and pins", async () => {
    const first = await say("tunde", open, "Order 1042 has been at the depot for three days.");
    const reply = await say("kemi", open, "Chasing the carrier now.", { parent_id: first });
    // An answer to an answer joins the same thread.
    await say("tunde", open, "Thank you.", { parent_id: reply });

    const page = (await as("kemi").get(`/v1/agent/channels/${open}/posts`)).json();
    assert.deepEqual(page.posts.map((post: { id: string; reply_count: number }) => [post.id, post.reply_count]), [[first, 2]]);
    const thread = (await as("kemi").get(`/v1/agent/posts/${reply}`)).json();
    assert.equal(thread.post.id, first);
    assert.deepEqual(thread.replies.map((entry: { body: string }) => entry.body), ["Chasing the carrier now.", "Thank you."]);

    assert.equal((await as("kemi").patch(`/v1/agent/posts/${first}`, { body: "Hijacked" })).statusCode, 403);
    assert.equal((await as("tunde").patch(`/v1/agent/posts/${first}`, { body: "Order 1042 has been at the depot for four days." })).statusCode, 204);
    assert.ok((await as("kemi").get(`/v1/agent/posts/${first}`)).json().post.edited_at);

    assert.equal((await as("kemi").post(`/v1/agent/posts/${first}/pin`, { pinned: true })).statusCode, 204);
    assert.deepEqual((await as("eng").get(`/v1/agent/channels/${open}/posts`)).json().pinned.map((post: { id: string }) => post.id), [first]);

    // Removal: by its author, or by the channel's owner as moderation; not by anyone else.
    assert.equal((await as("eng").delete(`/v1/agent/posts/${reply}`)).statusCode, 403);
    assert.equal((await as("tunde").delete(`/v1/agent/posts/${reply}`)).statusCode, 204);
    const after = (await as("kemi").get(`/v1/agent/posts/${first}`)).json();
    assert.deepEqual(after.replies.map((entry: { body: string }) => entry.body), ["Thank you."]);
    const stored = await ownerPool.query<{ body: string | null }>("SELECT body FROM channel_posts WHERE id = $1", [reply]);
    assert.equal(stored.rows[0]!.body, null, "the words are gone, not hidden");
  });

  test("unread is counted for each person and cleared when they have read", async () => {
    const mine = async (who: Who) => ((await as(who).get("/v1/agent/channels")).json().channels as { id: string; unread: number }[]).find((entry) => entry.id === open)!.unread;
    await as("kemi").post(`/v1/agent/channels/${open}/read`);
    assert.equal(await mine("kemi"), 0);
    await say("tunde", open, "Carrier says tomorrow.");
    await say("tunde", open, "Customer told.");
    assert.equal(await mine("kemi"), 2);
    assert.equal(await mine("tunde"), 0, "nobody's own words are unread to them");
    await as("kemi").post(`/v1/agent/channels/${open}/read`);
    assert.equal(await mine("kemi"), 0);
  });
});

describe("mentions and the Activity inbox", () => {
  let general: string;

  before(async () => {
    general = await channelNamed("tunde", `general-${unique()}`);
    for (const who of ["admin", "tunde", "eng", "kemi", "hr"] as const) await clear(who);
  });

  test("a mention reaches the person mentioned, and nobody is told about their own words", async () => {
    const post = await say("tunde", general, `${at("kemi")} can you look at the carrier portal? ${at("tunde")}`);
    const items = await inbox("kemi");
    assert.equal(items.length, 1);
    assert.deepEqual([items[0]!.kind, items[0]!.actors, items[0]!.read, items[0]!.where!.type, items[0]!.where!.post_id], ["mention", ["tunde"], false, "channel", post]);
    assert.match(items[0]!.excerpt!, /^@kemi can you look at the carrier portal\?/, "shown as a name, not as markup");
    assert.equal(await unread("kemi"), 1);
    assert.equal(await unread("tunde"), 0);
    // An inbox is its owner's alone.
    assert.equal((await as("eng").post("/v1/agent/activity/read", { ids: [items[0]!.id] })).json().changed, 0);
    assert.equal(await unread("kemi"), 1);
  });

  test("a team is mentioned as a whole, and a busy thread is one line that counts", async () => {
    await clear("kemi");
    const root = await say("tunde", general, `@[Engineering](team:${a.teams.Engineering}) the export job is failing for one customer.`);
    assert.deepEqual((await inbox("eng")).map((item) => item.kind), ["mention"]);
    assert.equal(await unread("kemi"), 0, "she is not in that team");

    await say("eng", general, "Looking.", { parent_id: root });
    await say("eng", general, "Found it: a timeout.", { parent_id: root });
    await say("kemi", general, "Seen the same on another account.", { parent_id: root });
    const tundes = await inbox("tunde");
    assert.equal(tundes.length, 1, "three replies, one line");
    assert.deepEqual([tundes[0]!.kind, tundes[0]!.events, tundes[0]!.actors], ["reply", 3, ["kemi", "eng"]]);
    assert.match(tundes[0]!.excerpt!, /Seen the same/, "it points at the newest");
    // The engineer, who answered, hears the reply that came after.
    assert.ok((await inbox("eng")).some((item) => item.kind === "mention" && item.events === 2));

    // Opening the thread reads it. A reply after that starts a new line.
    assert.equal((await as("tunde").post("/v1/agent/activity/read", { thread_id: root })).json().changed, 1);
    assert.equal(await unread("tunde"), 0);
    // Someone who stops following hears no more of it.
    assert.equal((await as("tunde").post(`/v1/agent/posts/${root}/follow`, { following: false })).statusCode, 204);
    await say("eng", general, "Fix is deployed.", { parent_id: root });
    assert.equal(await unread("tunde"), 0);
    assert.equal(await unread("kemi"), 1);
  });

  test("a mention in a private channel tells only people who are in it", async () => {
    const secret = await channelNamed("tunde", `private-${unique()}`, { visibility: "private", member_ids: [a.id.eng] });
    await clear("eng");
    await clear("kemi");
    await say("tunde", secret, `${at("eng")} and ${at("kemi")}: the reorganisation is on Friday.`);
    assert.equal(await unread("eng"), 1);
    assert.equal(await unread("kemi"), 0, "she is not in the channel, so she is told nothing, not even that she was named");
  });

  test("filters, read and unread, and reading everything", async () => {
    await clear("kemi");
    await say("tunde", general, `${at("kemi")} one`);
    const request = await ticket(a, "Assigned to Kemi");
    assert.equal((await as("tunde").post(`/v1/agent/tickets/${request.id}/assign`, { assignee_id: a.id.kemi })).statusCode, 204);

    const mentions = await inbox("kemi", "mentions");
    assert.ok(mentions.every((item) => item.kind === "mention"));
    assert.equal(mentions.filter((item) => !item.read).length, 1, "the filter keeps what was read, and one is new");
    const assigned = await inbox("kemi", "assigned");
    assert.deepEqual(assigned.map((item) => [item.kind, item.where!.reference, item.where!.subject]), [["assigned", request.reference, "Assigned to Kemi"]]);
    assert.equal((await inbox("kemi", "unread")).length, 2);

    assert.equal((await as("kemi").post("/v1/agent/activity/read", { ids: [assigned[0]!.id] })).json().changed, 1);
    assert.equal(await unread("kemi"), 1);
    assert.equal((await as("kemi").post("/v1/agent/activity/read", { ids: [assigned[0]!.id], unread: true })).json().changed, 1);
    assert.equal(await unread("kemi"), 2);
    assert.equal((await as("kemi").post("/v1/agent/activity/read", { all: true })).json().changed, 2);
    assert.equal((await inbox("kemi", "unread")).length, 0);
    assert.equal((await inbox("kemi", "all")).length >= 2, true, "read lines are kept");
  });
});

describe("software support: asking a colleague for help on a request", () => {
  let request: { id: string; reference: string };
  let note: string;

  test("the agent mentions Engineering in a team-only note and keeps the request", async () => {
    request = await ticket(a, "Export fails on 4.2.1");
    await as("tunde").post(`/v1/agent/tickets/${request.id}/claim`);
    for (const who of ["tunde", "eng", "kemi"] as const) await clear(who);

    const asked = await as("tunde").post(`/v1/agent/tickets/${request.id}/messages`, {
      visibility: "internal",
      body: `@[Engineering](team:${a.teams.Engineering}) is this the timeout from last week? Customer is on 4.2.1.`,
    });
    assert.equal(asked.statusCode, 201, asked.body);
    note = asked.json().id;

    const engs = await inbox("eng");
    assert.deepEqual(engs.map((item) => [item.kind, item.where!.type, item.where!.reference, item.where!.message_id]), [["mention", "ticket", request.reference, note]]);
    assert.match(engs[0]!.excerpt!, /^@Engineering is this the timeout/);
    assert.equal((await owner(request.id)).assignee_id, a.id.tunde, "asking for help does not hand the request over");
  });

  test("the engineer answers privately, the agent hears of it, and the customer never sees any of it", async () => {
    const answered = await as("eng").post(`/v1/agent/tickets/${request.id}/messages`, { visibility: "internal", body: "Yes. Fixed in 4.2.2: ask them to update.", reply_to_id: note });
    assert.equal(answered.statusCode, 201, answered.body);

    const tundes = await inbox("tunde");
    assert.deepEqual(tundes.map((item) => [item.kind, item.actors, item.where!.reference, item.where!.message_id]), [["reply", ["eng"], request.reference, answered.json().id]]);
    assert.match(tundes[0]!.excerpt!, /Fixed in 4\.2\.2/);
    assert.equal((await owner(request.id)).assignee_id, a.id.tunde);

    const detail = (await as("kemi").get(`/v1/agent/tickets/${request.id}`)).json();
    const notes = detail.messages.filter((message: { visibility: string }) => message.visibility === "internal");
    assert.deepEqual(notes.map((message: { reply_to_id: string | null }) => message.reply_to_id), [null, note], "a colleague opening it later finds the decision, in its thread");

    // A note cannot hang from the customer's message, and a reply to the customer cannot hang from a note.
    const customerMessage = detail.messages.find((message: { visibility: string }) => message.visibility === "public").id;
    assert.equal((await as("eng").post(`/v1/agent/tickets/${request.id}/messages`, { visibility: "internal", body: "x", reply_to_id: customerMessage })).statusCode, 404);
    assert.equal((await as("tunde").post(`/v1/agent/tickets/${request.id}/messages`, { visibility: "public", body: "x", reply_to_id: note })).statusCode, 422);
  });

  test("the agent answers the customer; a mention's markup never reaches them", async () => {
    const reply = await as("tunde").post(`/v1/agent/tickets/${request.id}/messages`, { visibility: "public", body: `Please update to 4.2.2. ${at("eng")} confirmed the fix.` });
    assert.equal(reply.statusCode, 201, reply.body);
    const stored = await ownerPool.query<{ body: string }>("SELECT body FROM messages WHERE id = $1", [reply.json().id]);
    assert.equal(stored.rows[0]!.body, "Please update to 4.2.2. @eng confirmed the fix.");
    // A reply to the customer is not team talk: nobody is mentioned by it.
    assert.ok(!(await inbox("eng")).some((item) => item.where?.message_id === reply.json().id));
  });

  test("someone who may not see the request is not told about it, even when named", async () => {
    await clear("hr");
    await as("tunde").post(`/v1/agent/tickets/${request.id}/messages`, { visibility: "internal", body: `${at("hr")} for your records.` });
    assert.equal(await unread("hr"), 0);
  });
});

describe("sharing a request in a channel", () => {
  let wide: string;
  let request: { id: string; reference: string };
  let post: string;

  test("the request is shown only to people who may see it; to everyone else the post is a closed door", async () => {
    wide = await channelNamed("tunde", `everyone-${unique()}`, { member_ids: [a.id.kemi, a.id.hr] });
    request = await ticket(a, "Refund for Ada Customer, card ending 4242");
    post = await say("tunde", wide, "Can someone in finance look at this one?", { ticket_id: request.id });

    const seenBy = async (who: Who) => (await as(who).get(`/v1/agent/channels/${wide}/posts`)).json().posts.find((entry: { id: string }) => entry.id === post);
    const kemis = await seenBy("kemi");
    assert.deepEqual([kemis.record.visible, kemis.record.reference, kemis.record.subject], [true, request.reference, "Refund for Ada Customer, card ending 4242"]);

    // HR works the employee desk only. She is in the channel and reads the post, and learns nothing of the request.
    const hrs = await as("hr").get(`/v1/agent/channels/${wide}/posts`);
    assert.deepEqual(hrs.json().posts.find((entry: { id: string }) => entry.id === post).record, { type: "ticket", id: request.id, visible: false });
    for (const secret of [request.reference, "Refund for Ada", "4242", "Ada Customer"]) {
      assert.ok(!hrs.body.includes(secret), `"${secret}" must not reach someone who cannot see the request`);
      assert.ok(!(await as("hr").get(`/v1/agent/posts/${post}`)).body.includes(secret));
    }
    assert.equal((await as("hr").get(`/v1/agent/tickets/${request.id}`)).statusCode, 404, "the link gives no way in");
    assert.equal((await as("hr").get(`/v1/agent/tickets/${request.id}/discussions`)).json().discussions.length, 0);
  });

  test("sharing does not move the request, and it shows where it is being discussed", async () => {
    assert.deepEqual(await owner(request.id), { assignee_id: null, team_id: a.teams.General });
    const where = (await as("kemi").get(`/v1/agent/tickets/${request.id}/discussions`)).json().discussions;
    assert.deepEqual(where.map((entry: { id: string; channel_id: string; author_name: string }) => [entry.id, entry.channel_id, entry.author_name]), [[post, wide, "tunde"]]);
    // A discussion in a private channel is listed only for those who are in it.
    const secret = await channelNamed("tunde", `quiet-${unique()}`, { visibility: "private" });
    await say("tunde", secret, "Between us: this customer has asked three times.", { ticket_id: request.id });
    assert.equal((await as("tunde").get(`/v1/agent/tickets/${request.id}/discussions`)).json().discussions.length, 2);
    assert.equal((await as("kemi").get(`/v1/agent/tickets/${request.id}/discussions`)).json().discussions.length, 1);
  });

  test("nobody shares what they cannot see themselves", async () => {
    const elsewhere = await ticket(b, "Another company's request");
    assert.equal((await as("tunde").post(`/v1/agent/channels/${wide}/posts`, { body: "Look", ticket_id: elsewhere.id })).statusCode, 404);
    assert.equal((await as("hr").post(`/v1/agent/channels/${wide}/posts`, { body: "Look", ticket_id: request.id })).statusCode, 404);
  });
});

describe("taking access away", () => {
  test("someone removed from a private channel loses it through old links, old notifications and all", async () => {
    const room = await channelNamed("tunde", `room-${unique()}`, { visibility: "private", member_ids: [a.id.kemi] });
    await clear("kemi");
    const post = await say("tunde", room, `${at("kemi")} the supplier's contract ends in March.`);
    const before = (await inbox("kemi"))[0]!;
    assert.equal(before.accessible, true);
    assert.match(before.excerpt!, /supplier's contract/);

    assert.equal((await as("tunde").post(`/v1/agent/channels/${room}/members`, { membership_id: a.id.kemi, remove: true })).statusCode, 200);
    assert.equal((await as("kemi").get(`/v1/agent/posts/${post}`)).statusCode, 404);
    assert.equal((await as("kemi").get(`/v1/agent/channels/${room}/posts`)).statusCode, 404);
    const kept = await as("kemi").get("/v1/agent/activity");
    const line = (kept.json().items as Item[]).find((item) => item.id === before.id)!;
    assert.deepEqual([line.accessible, line.excerpt, line.where], [false, null, null]);
    assert.ok(!kept.body.includes("supplier"), "the words went with the access");
  });

  test("someone who can no longer see a request loses what their inbox said about it", async () => {
    const request = await ticket(a, "Confidential pricing for Acme");
    await clear("eng");
    await as("tunde").post(`/v1/agent/tickets/${request.id}/messages`, { visibility: "internal", body: `${at("eng")} they were quoted 40% off.` });
    assert.match((await inbox("eng"))[0]!.excerpt!, /40% off/);

    // Moved to the employee desk only: customers' requests are no longer theirs.
    assert.equal((await as("admin").patch(`/v1/admin/members/${a.id.eng}`, { desks: ["employee"] })).statusCode, 204);
    const now = await as("eng").get("/v1/agent/activity");
    const line = (now.json().items as Item[])[0]!;
    assert.deepEqual([line.accessible, line.excerpt, line.where], [false, null, null]);
    for (const secret of ["40% off", "Acme", request.reference]) assert.ok(!now.body.includes(secret));
    assert.equal((await as("admin").patch(`/v1/admin/members/${a.id.eng}`, { desks: ["customer"] })).statusCode, 204);
  });
});

describe("the directory", () => {
  test("everyone can see who is on the team and who works each queue, without anyone's email address", async () => {
    const seen = await as("kemi").get("/v1/agent/directory");
    assert.equal(seen.statusCode, 200, seen.body);
    const { people, teams } = seen.json() as {
      people: { id: string; display_name: string; role_name: string; queues: string[]; administers: string[]; services: string[] }[];
      teams: { id: string; name: string; lead_name: string | null; members: { id: string; name: string }[] }[];
    };
    assert.deepEqual(people.find((person) => person.id === a.id.eng)!.queues, ["Engineering"]);
    // Each queue comes with its colour, the same one it has everywhere else in the desk.
    const colours = (await ownerPool.query<{ name: string; color: string }>("SELECT name, color FROM teams WHERE workspace_id = $1", [a.workspaceId])).rows;
    const engineering = colours.find((row) => row.name === "Engineering")!.color;
    assert.deepEqual((people.find((person) => person.id === a.id.eng) as unknown as { queue_tags: { name: string; color: string }[] }).queue_tags, [{ name: "Engineering", color: engineering }]);
    assert.equal((teams.find((team) => team.name === "Engineering") as unknown as { color: string }).color, engineering);
    assert.deepEqual(people.find((person) => person.id === a.id.admin)!.administers, ["Integrations", "Desk settings", "Billing"]);
    assert.deepEqual(people.find((person) => person.id === a.id.kemi)!.administers, []);
    assert.ok(teams.find((team) => team.name === "Engineering")!.members.some((member) => member.id === a.id.eng));
    assert.ok(!seen.body.includes("@collab.test"), "a directory of names, not of addresses");
    // A confidential service is not named beside the people who handle it.
    assert.ok(!seen.body.includes("Speak to HR in confidence"));
    // Another workspace's people are not in it.
    assert.ok(!people.some((person) => person.id === b.id.kemi));
  });

  test("a queue's escalation contact is set by whoever manages the desk; each person says what they look after", async () => {
    const queue = a.teams.Engineering!;
    assert.equal((await call("PUT", a.cookie.kemi, `/v1/admin/queues/${queue}/lead`, { membership_id: a.id.eng })).statusCode, 403);
    assert.equal((await call("PUT", a.cookie.admin, `/v1/admin/queues/${queue}/lead`, { membership_id: b.id.eng })).statusCode, 422);
    assert.equal((await call("PUT", a.cookie.admin, `/v1/admin/queues/${queue}/lead`, { membership_id: a.id.eng })).statusCode, 204);
    assert.equal((await call("PUT", a.cookie.eng, "/v1/staff/profile", { responsibilities: "The export service and its queue", away_until: "2099-01-01" })).statusCode, 204);

    const seen = (await as("tunde").get("/v1/agent/directory")).json();
    assert.equal(seen.teams.find((team: { id: string }) => team.id === queue).lead_name, "eng");
    const eng = seen.people.find((person: { id: string }) => person.id === a.id.eng);
    assert.deepEqual([eng.responsibilities, eng.away_until], ["The export service and its queue", "2099-01-01"]);
    // Nobody sets another person's.
    assert.equal(seen.people.find((person: { id: string }) => person.id === a.id.tunde).responsibilities, null);
  });
});

describe("reactions, changing a post's link, and direct messages", () => {
  test("anyone who can read a post reacts; each person once per emoji; a private channel's stay private", async () => {
    const room = await channelNamed("tunde", `react-${unique()}`);
    const post = await say("tunde", room, "Deploy is done.");
    const react = (who: Who, emoji: string, on = true, fixture = a) => as(who, fixture).post(`/v1/agent/posts/${post}/reactions`, { emoji, on });
    assert.equal((await react("kemi", "👍")).statusCode, 200);
    await react("kemi", "👍");
    const both = await react("eng", "👍");
    assert.deepEqual(both.json().reactions.map((r: { emoji: string; count: number }) => [r.emoji, r.count]), [["👍", 2]], "once each, however often");
    await react("eng", "🎉");
    assert.equal((await react("kemi", "hello")).statusCode, 422, "emoji only");
    assert.equal((await react("kemi", "123")).statusCode, 422);
    assert.equal((await react("admin", "👍", true, b)).statusCode, 404, "another workspace cannot see it");

    const seen = (await as("tunde").get(`/v1/agent/channels/${room}/posts`)).json().posts.find((p: { id: string }) => p.id === post);
    assert.deepEqual(seen.reactions.map((r: { emoji: string; count: number; mine: boolean; people: string[] }) => [r.emoji, r.count, r.mine, r.people]), [["👍", 2, false, ["kemi", "eng"]], ["🎉", 1, false, ["eng"]]]);
    const off = await react("kemi", "👍", false);
    assert.deepEqual(off.json().reactions.map((r: { emoji: string; count: number }) => [r.emoji, r.count]), [["👍", 1], ["🎉", 1]]);

    const hidden = await channelNamed("tunde", `quiet-${unique()}`, { visibility: "private" });
    const secret = await say("tunde", hidden, "Just us.");
    assert.equal((await as("kemi").post(`/v1/agent/posts/${secret}/reactions`, { emoji: "👍" })).statusCode, 404, "not in the private channel");
  });

  test("the author points a post at another request, or takes the link away", async () => {
    const room = await channelNamed("tunde", `link-${unique()}`);
    const first = await ticket(a, "Export fails");
    const second = await ticket(a, "Login loops");
    const post = await say("tunde", room, "Look at this one", { ticket_id: first.id });
    const recordOf = async () => (await as("kemi").get(`/v1/agent/posts/${post}`)).json().post.record as { id: string } | null;
    assert.equal((await recordOf())?.id, first.id);
    assert.equal((await as("kemi").patch(`/v1/agent/posts/${post}`, { ticket_id: second.id })).statusCode, 403, "only its author");
    assert.equal((await as("tunde").patch(`/v1/agent/posts/${post}`, { ticket_id: second.id })).statusCode, 204);
    assert.equal((await recordOf())?.id, second.id);
    assert.equal((await as("tunde").patch(`/v1/agent/posts/${post}`, { ticket_id: (await ticket(b, "Theirs")).id })).statusCode, 404, "a request from elsewhere");
    assert.equal((await as("tunde").patch(`/v1/agent/posts/${post}`, { ticket_id: null })).statusCode, 204);
    assert.equal(await recordOf(), null);
    assert.equal((await as("tunde").patch(`/v1/agent/posts/${post}`, {})).statusCode, 400);
  });

  test("a direct message: the same people always come back to one conversation, nobody else can read it, and the others are told", async () => {
    await clear("kemi");
    const opened = await as("tunde").post("/v1/agent/direct", { member_ids: [a.id.kemi] });
    assert.equal(opened.statusCode, 201, opened.body);
    const dm = opened.json();
    assert.deepEqual([dm.kind, dm.visibility, dm.label, dm.direct_with.map((p: { name: string }) => p.name)], ["direct", "private", "kemi", ["kemi"]]);
    const again = await as("kemi").post("/v1/agent/direct", { member_ids: [a.id.tunde] });
    assert.deepEqual([again.statusCode, again.json().id, again.json().label], [200, dm.id, "tunde"], "from either side, the same one");

    await say("tunde", dm.id, "Can you take the 4pm call?");
    await say("tunde", dm.id, "It's the Lagos customer.");
    const told = (await inbox("kemi")).find((item) => item.where?.channel_id === dm.id)!;
    assert.deepEqual([told.kind, told.events, told.where?.channel_name, (told.where as { direct?: boolean }).direct], ["mention", 2, "tunde", true], "one line, counting the messages");
    assert.equal((await as("eng").get(`/v1/agent/channels/${dm.id}/posts`)).statusCode, 404, "nobody else");
    assert.equal((await as("admin").get(`/v1/agent/channels/${dm.id}/posts`)).statusCode, 404, "not even an administrator");
    assert.ok(!(await as("eng").get("/v1/agent/channels")).json().channels.some((c: { id: string }) => c.id === dm.id));

    assert.equal((await as("tunde").post(`/v1/agent/channels/${dm.id}/members`, { membership_id: a.id.eng })).statusCode, 409, "it keeps its people");
    assert.equal((await as("tunde").post(`/v1/agent/channels/${dm.id}/leave`)).statusCode, 409);
    assert.equal((await as("tunde").post("/v1/agent/direct", { member_ids: [b.id.kemi] })).statusCode, 422, "someone from another workspace");
    const group = await as("tunde").post("/v1/agent/direct", { member_ids: [a.id.kemi, a.id.eng] });
    assert.equal(group.statusCode, 201);
    assert.equal(group.json().label, "eng, kemi");
    assert.notEqual(group.json().id, dm.id, "a different set of people is a different conversation");
  });
});

describe("answering from a notification", () => {
  test("a mention is answered in its thread, a direct message in the conversation, a note's mention with a team-only note; then the line is read", async () => {
    await clear("kemi");
    const room = await channelNamed("tunde", `quick-${unique()}`, { member_ids: [a.id.kemi] });
    const asked = await say("tunde", room, `${at("kemi")} can you check order 1042?`);
    const line = (await inbox("kemi")).find((item) => item.where?.post_id === asked)!;
    const answer = (who: Who, id: string, body: string) => as(who).post(`/v1/agent/activity/${id}/reply`, { body });
    assert.equal((await answer("eng", line.id, "Not mine")).statusCode, 404, "only my own lines");
    const done = await answer("kemi", line.id, "On it");
    assert.deepEqual([done.statusCode, done.json().type], [201, "post"], done.body);
    const thread = (await as("tunde").get(`/v1/agent/posts/${asked}`)).json();
    assert.deepEqual(thread.replies.map((r: { body: string; author_name: string }) => [r.body, r.author_name]), [["On it", "kemi"]], "in the thread");
    assert.ok(!(await inbox("kemi")).some((item) => item.id === line.id), "and read");

    // A direct message: answered in the conversation, not in a thread.
    await clear("kemi");
    const dm = (await as("tunde").post("/v1/agent/direct", { member_ids: [a.id.kemi] })).json();
    await say("tunde", dm.id, "Free at 4?");
    const dmLine = (await inbox("kemi")).find((item) => item.where?.channel_id === dm.id)!;
    assert.equal((await answer("kemi", dmLine.id, "Yes")).statusCode, 201);
    const conversation = (await as("tunde").get(`/v1/agent/channels/${dm.id}/posts`)).json().posts.map((p: { body: string; parent_id: string | null }) => [p.body, p.parent_id]);
    assert.deepEqual(conversation[0], ["Yes", null], "a message of its own in the conversation");

    // A mention in a team-only note: answered with a team-only note on the request, never to the customer.
    await clear("kemi");
    const request = await ticket(a, "Refund not showing");
    const note = await as("tunde").post(`/v1/agent/tickets/${request.id}/messages`, { body: `${at("kemi")} is this the double charge?`, visibility: "internal" });
    assert.equal(note.statusCode, 201, note.body);
    const noteLine = (await inbox("kemi")).find((item) => item.where?.ticket_id === request.id)!;
    const noted = await answer("kemi", noteLine.id, "Yes, refund it");
    assert.deepEqual([noted.statusCode, noted.json().type], [201, "note"], noted.body);
    const saved = await ownerPool.query<{ visibility: string; reply_to_id: string | null }>("SELECT visibility, reply_to_id FROM messages WHERE id = $1", [noted.json().id]);
    assert.deepEqual([saved.rows[0]!.visibility, saved.rows[0]!.reply_to_id], ["internal", note.json().id]);

    // Something handed over is answered in the desk.
    await clear("kemi");
    assert.equal((await as("tunde").post(`/v1/agent/tickets/${request.id}/assign`, { assignee_id: a.id.kemi })).statusCode, 204);
    const handed = (await inbox("kemi")).find((item) => item.kind === "assigned")!;
    assert.equal((await answer("kemi", handed.id, "Thanks")).statusCode, 409);
  });
});
