import "./env.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { createPool, loadRootEnv, requireEnv, withWorkspace, type Pool } from "@logaxp/db";
import { loadConfig } from "../src/config.ts";
import { generateApiKey } from "../src/lib/secrets.ts";
import { StreamHub, type StreamEvent } from "../src/lib/stream.ts";
import { provisionWorkspace, type Provisioned } from "../src/provision.ts";
import { buildApp } from "../src/server.ts";

// The isolation suite (BUILD_SPEC.md section 7). Two freshly provisioned
// workspaces; every test acts as workspace B and tries to reach workspace A's
// data, first through the API and then directly as the application database
// role. Needs a migrated database: pnpm db:up && pnpm db:migrate.
//
// Each new endpoint or surface must add its cross-workspace test here.

loadRootEnv();

interface Fixture extends Provisioned {
  slug: string;
  apiKey: string;
  email: string;
  cookie: string;
}

const PASSWORD = `test-${randomBytes(12).toString("hex")}`;
let ownerPool: Pool;
let appPool: Pool;
let app: FastifyInstance;
let hub: StreamHub;
let a: Fixture;
let b: Fixture;
let ticketInA: { id: string; reference: string };

async function provision(label: string): Promise<Fixture> {
  const suffix = randomBytes(4).toString("hex");
  const slug = `iso-${label}-${suffix}`;
  const email = `agent-${suffix}@${label}.test`;
  const { key } = generateApiKey("sandbox");
  const provisioned = await provisionWorkspace(ownerPool, {
    slug,
    name: `Isolation ${label.toUpperCase()}`,
    ticketPrefix: label === "a" ? "ISA" : "ISB",
    staff: [{ email, displayName: `Agent ${label.toUpperCase()}`, role: "agent", password: PASSWORD }],
    application: {
      name: `App ${label}`,
      slug: `app-${label}`,
      contextFields: [{ key: "booking_reference", label: "Booking reference", valueType: "string" }],
    },
    teams: [
      { name: "Payments", members: [email], routes: ["payment"] },
      { name: "General", isFallback: true, members: [email] },
    ],
    sandboxApiKey: key,
    secretsKey: requireEnv("SECRETS_KEY"),
  });

  const signIn = await app.inject({
    method: "POST",
    url: "/v1/staff/sessions",
    payload: { workspace: slug, email, password: PASSWORD },
  });
  assert.equal(signIn.statusCode, 204, signIn.body);
  const session = signIn.cookies.find((cookie) => cookie.name === "lxp_staff");
  assert.ok(session, "sign-in sets a session cookie");

  return { ...provisioned, slug, apiKey: key, email, cookie: `lxp_staff=${session.value}` };
}

function createTicket(
  fixture: Fixture,
  idempotencyKey: string,
  context: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return app.inject({
    method: "POST",
    url: "/v1/tickets",
    headers: { authorization: `Bearer ${fixture.apiKey}`, "idempotency-key": idempotencyKey },
    payload: {
      customer: { external_user_id: "user-1", email: "customer@example.com", name: "Test Customer" },
      subject: "Problem with my booking",
      body: "Something went wrong.",
      context,
      ...extra,
    },
  });
}

before(async () => {
  ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
  appPool = createPool(requireEnv("DATABASE_APP_URL"));
  const config = loadConfig();
  hub = new StreamHub();
  await hub.start(requireEnv("DATABASE_APP_URL"));
  app = await buildApp(
    appPool,
    { ...config, rateLimits: { global: 100_000, signIn: 100_000, createTicket: 100_000, portalSignIn: 100_000, upload: 100_000, signup: 100_000, ai: 100_000 } },
    { hub },
  );

  a = await provision("a");
  b = await provision("b");

  const created = await createTicket(a, "seed-ticket", { booking_reference: "A-SECRET-001" });
  assert.equal(created.statusCode, 201, created.body);
  ticketInA = created.json();

  const note = await app.inject({
    method: "POST",
    url: `/v1/agent/tickets/${ticketInA.id}/messages`,
    headers: { cookie: a.cookie },
    payload: { body: "Team-only note in A", visibility: "internal" },
  });
  assert.equal(note.statusCode, 201, note.body);
});

after(async () => {
  await app.close();
  await hub.stop();
  await appPool.end();
  await ownerPool.end();
});

describe("through the API, workspace B cannot reach workspace A", () => {
  test("A's own agent can see the ticket (the fixture is real)", async () => {
    const response = await app.inject({ url: `/v1/agent/tickets/${ticketInA.id}`, headers: { cookie: a.cookie } });
    assert.equal(response.statusCode, 200);
    const ticket = response.json();
    assert.equal(ticket.reference, ticketInA.reference);
    assert.equal(ticket.verified_context.fields[0].value, "A-SECRET-001");
    assert.equal(ticket.messages.length, 2);
  });

  test("B's inbox does not list A's ticket", async () => {
    const response = await app.inject({ url: "/v1/agent/tickets", headers: { cookie: b.cookie } });
    assert.equal(response.statusCode, 200);
    assert.ok(!response.body.includes(ticketInA.id));
    assert.ok(!response.body.includes("A-SECRET-001"));
  });

  test("B cannot read A's ticket by ID", async () => {
    const response = await app.inject({ url: `/v1/agent/tickets/${ticketInA.id}`, headers: { cookie: b.cookie } });
    assert.equal(response.statusCode, 404);
  });

  test("B cannot reply to, claim or resolve A's ticket", async () => {
    const attempts = [
      { url: `/v1/agent/tickets/${ticketInA.id}/messages`, payload: { body: "intrusion", visibility: "public" } },
      { url: `/v1/agent/tickets/${ticketInA.id}/claim`, payload: {} },
      { url: `/v1/agent/tickets/${ticketInA.id}/resolve`, payload: { resolution_reason: "intrusion" } },
    ];
    for (const attempt of attempts) {
      const response = await app.inject({ method: "POST", headers: { cookie: b.cookie }, ...attempt });
      assert.equal(response.statusCode, 404, `${attempt.url} -> ${response.body}`);
    }
    const unchanged = await app.inject({ url: `/v1/agent/tickets/${ticketInA.id}`, headers: { cookie: a.cookie } });
    const ticket = unchanged.json();
    assert.equal(ticket.status, "open");
    assert.equal(ticket.assignee_id, null);
    assert.equal(ticket.messages.length, 2);
  });

  test("B's event stream contains none of A's events", async () => {
    const mine = await app.inject({ url: "/v1/agent/events?after=0", headers: { cookie: a.cookie } });
    assert.ok(mine.json().events.length >= 2, "A sees its own events");
    const theirs = await app.inject({ url: "/v1/agent/events?after=0", headers: { cookie: b.cookie } });
    assert.equal(theirs.statusCode, 200);
    assert.deepEqual(theirs.json().events, []);
  });

  test("B's API key creates tickets only in B, even with A's idempotency key", async () => {
    const response = await createTicket(b, "seed-ticket");
    assert.equal(response.statusCode, 201, response.body);
    const created = response.json();
    assert.notEqual(created.id, ticketInA.id);
    assert.match(created.reference, /^ISB-/);
    const seenByA = await app.inject({ url: `/v1/agent/tickets/${created.id}`, headers: { cookie: a.cookie } });
    assert.equal(seenByA.statusCode, 404);
  });

  test("requests without credentials are rejected", async () => {
    assert.equal((await app.inject({ url: "/v1/agent/tickets" })).statusCode, 401);
    assert.equal((await app.inject({ url: "/v1/agent/events" })).statusCode, 401);
    const noKey = await app.inject({ method: "POST", url: "/v1/tickets", payload: {} });
    assert.equal(noKey.statusCode, 401);
    const badKey = await app.inject({
      method: "POST",
      url: "/v1/tickets",
      headers: { authorization: "Bearer lxp_sk_sandbox_not-a-real-key", "idempotency-key": "x" },
      payload: {},
    });
    assert.equal(badKey.statusCode, 401);
  });
});

describe("in the database, the application role is confined to one workspace", () => {
  test("no workspace set: no rows are visible", async () => {
    for (const table of ["tickets", "messages", "contacts", "ticket_events", "app_credentials", "workspaces"]) {
      const { rows } = await appPool.query(`SELECT count(*)::int AS n FROM ${table}`);
      assert.equal(rows[0].n, 0, `${table} leaked rows with no workspace set`);
    }
  });

  test("scoped to B: A's rows are invisible", async () => {
    await withWorkspace(appPool, b.workspaceId, async (tx) => {
      const ticket = await tx.query("SELECT 1 FROM tickets WHERE id = $1", [ticketInA.id]);
      assert.equal(ticket.rowCount, 0);
      const messages = await tx.query("SELECT 1 FROM messages WHERE ticket_id = $1", [ticketInA.id]);
      assert.equal(messages.rowCount, 0);
      const workspaces = await tx.query("SELECT id FROM workspaces");
      assert.deepEqual(workspaces.rows, [{ id: b.workspaceId }]);
    });
  });

  test("scoped to B: cannot write a row labelled as A", async () => {
    await assert.rejects(
      withWorkspace(appPool, b.workspaceId, (tx) =>
        tx.query("INSERT INTO contacts (workspace_id, email) VALUES ($1, 'x@example.com')", [a.workspaceId]),
      ),
      /row-level security/,
    );
  });

  test("scoped to B: cannot attach a B row to A's ticket", async () => {
    await assert.rejects(
      withWorkspace(appPool, b.workspaceId, (tx) =>
        tx.query(
          `INSERT INTO messages (workspace_id, ticket_id, author_type, channel, visibility, body)
           VALUES ($1, $2, 'system', 'desk', 'internal', 'cross-workspace reference')`,
          [b.workspaceId, ticketInA.id],
        ),
      ),
      /foreign key/,
    );
  });

  test("scoped to B: updating or deleting A's rows affects nothing", async () => {
    await withWorkspace(appPool, b.workspaceId, async (tx) => {
      const updated = await tx.query("UPDATE tickets SET subject = 'defaced' WHERE id = $1", [ticketInA.id]);
      assert.equal(updated.rowCount, 0);
      const deleted = await tx.query("DELETE FROM messages WHERE ticket_id = $1", [ticketInA.id]);
      assert.equal(deleted.rowCount, 0);
    });
  });

  test("the event log cannot be rewritten, even inside its own workspace", async () => {
    await assert.rejects(
      withWorkspace(appPool, a.workspaceId, (tx) => tx.query("DELETE FROM ticket_events")),
      /permission denied/,
    );
  });

  test("the application role cannot read staff accounts or create workspaces", async () => {
    await assert.rejects(appPool.query("SELECT * FROM staff_users"), /permission denied/);
    await assert.rejects(
      appPool.query("INSERT INTO workspaces (slug, name, ticket_prefix) VALUES ('rogue-ws', 'Rogue', 'RG')"),
      /permission denied/,
    );
  });
});

describe("server API contract", () => {
  test("a retried request returns the same ticket", async () => {
    const key = `retry-${randomBytes(6).toString("hex")}`;
    const first = await createTicket(a, key);
    const second = await createTicket(a, key);
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.equal(second.headers["idempotent-replayed"], "true");
    assert.deepEqual(second.json(), first.json());
  });

  test("an undeclared context field is rejected and names the field", async () => {
    const response = await createTicket(a, `ctx-${randomBytes(6).toString("hex")}`, { card_number: "4242" });
    assert.equal(response.statusCode, 422);
    assert.equal(response.json().error.code, "undeclared_context_field");
    assert.deepEqual(response.json().error.details.fields, ["card_number"]);
  });

  test("a public reply writes its notification and delivery job in the same transaction", async () => {
    const reply = await app.inject({
      method: "POST",
      url: `/v1/agent/tickets/${ticketInA.id}/messages`,
      headers: { cookie: a.cookie },
      payload: { body: "We are looking into it.", visibility: "public" },
    });
    assert.equal(reply.statusCode, 201, reply.body);
    const messageId = reply.json().id;

    const notification = await withWorkspace(appPool, a.workspaceId, (tx) =>
      tx.query<{ id: string; status: string }>("SELECT id, status FROM notifications WHERE message_id = $1", [messageId]),
    );
    assert.equal(notification.rowCount, 1);
    assert.equal(notification.rows[0]!.status, "pending");

    const job = await ownerPool.query(
      "SELECT 1 FROM graphile_worker._private_jobs WHERE payload->>'notificationId' = $1",
      [notification.rows[0]!.id],
    );
    assert.equal(job.rowCount, 1);

    const ticket = (await app.inject({ url: `/v1/agent/tickets/${ticketInA.id}`, headers: { cookie: a.cookie } })).json();
    assert.equal(ticket.waiting_on, "customer");
    assert.equal(ticket.customer_status, "needs_your_reply");
  });
});

// ---------------------------------------------------------------------------
// Release 2 surfaces: team queues, assignment, search, saved replies, live push
// ---------------------------------------------------------------------------

const get = (fixture: Fixture, url: string) => app.inject({ url, headers: { cookie: fixture.cookie } });
const post = (fixture: Fixture, url: string, payload: unknown) =>
  app.inject({ method: "POST", url, headers: { cookie: fixture.cookie }, payload: payload as object });
const unique = () => randomBytes(6).toString("hex");

describe("routing and team queues", () => {
  test("a category with a rule goes to that team; anything else goes to the fallback team", async () => {
    const routed = (await createTicket(a, `route-${unique()}`, {}, { category: "payment" })).json();
    const unmatched = (await createTicket(a, `route-${unique()}`, {}, { category: "something_else" })).json();
    const uncategorised = (await createTicket(a, `route-${unique()}`)).json();

    assert.equal((await get(a, `/v1/agent/tickets/${routed.id}`)).json().team_id, a.teams.Payments);
    assert.equal((await get(a, `/v1/agent/tickets/${unmatched.id}`)).json().team_id, a.teams.General);
    assert.equal((await get(a, `/v1/agent/tickets/${uncategorised.id}`)).json().team_id, a.teams.General);

    const queue = (await get(a, `/v1/agent/tickets?view=team&team_id=${a.teams.Payments}`)).json().tickets;
    assert.deepEqual(queue.map((ticket: { id: string }) => ticket.id), [routed.id]);
  });

  test("B's counts and team queues contain nothing of A's", async () => {
    const counts = (await get(b, "/v1/agent/inbox-counts")).json();
    const teamIds = counts.teams.map((team: { id: string }) => team.id).sort();
    assert.deepEqual(teamIds, Object.values(b.teams).sort());

    const peek = await get(b, `/v1/agent/tickets?view=team&team_id=${a.teams.Payments}`);
    assert.deepEqual(peek.json().tickets, []);

    const members = (await get(b, "/v1/agent/members")).json().members;
    assert.deepEqual(members.map((member: { id: string }) => member.id), Object.values(b.memberships));
  });

  test("B cannot assign A's ticket, and A cannot assign to B's people or teams", async () => {
    const bMember = Object.values(b.memberships)[0]!;
    const aMember = Object.values(a.memberships)[0]!;

    const intrusion = await post(b, `/v1/agent/tickets/${ticketInA.id}/assign`, { assignee_id: bMember });
    assert.equal(intrusion.statusCode, 404);

    const foreignPerson = await post(a, `/v1/agent/tickets/${ticketInA.id}/assign`, { assignee_id: bMember });
    assert.equal(foreignPerson.statusCode, 422);
    assert.equal(foreignPerson.json().error.code, "unknown_assignee");

    const foreignTeam = await post(a, `/v1/agent/tickets/${ticketInA.id}/assign`, { team_id: b.teams.General });
    assert.equal(foreignTeam.statusCode, 422);
    assert.equal(foreignTeam.json().error.code, "unknown_team");

    const own = await post(a, `/v1/agent/tickets/${ticketInA.id}/assign`, {
      assignee_id: aMember,
      team_id: a.teams.Payments,
    });
    assert.equal(own.statusCode, 204, own.body);
    const ticket = (await get(a, `/v1/agent/tickets/${ticketInA.id}`)).json();
    assert.equal(ticket.assignee_id, aMember);
    assert.equal(ticket.team_name, "Payments");

    const unassign = await post(a, `/v1/agent/tickets/${ticketInA.id}/assign`, { assignee_id: null });
    assert.equal(unassign.statusCode, 204);
    assert.equal((await get(a, `/v1/agent/tickets/${ticketInA.id}`)).json().assignee_id, null);
  });
});

describe("search", () => {
  test("finds words in the subject, a message and a team-only note, inside the workspace only", async () => {
    const word = `zebrafinch${unique()}`;
    const noteWord = `quokka${unique()}`;
    const created = (
      await app.inject({
        method: "POST",
        url: "/v1/tickets",
        headers: { authorization: `Bearer ${a.apiKey}`, "idempotency-key": `search-${unique()}` },
        payload: {
          customer: { external_user_id: "user-search", name: "Searchable Person" },
          subject: "Refund request",
          body: `My order mentions ${word} somewhere.`,
        },
      })
    ).json();
    await post(a, `/v1/agent/tickets/${created.id}/messages`, { body: `Internal: ${noteWord}`, visibility: "internal" });

    for (const query of [word, noteWord, created.reference, created.reference.slice(0, 7)]) {
      const mine = (await get(a, `/v1/agent/search?q=${encodeURIComponent(query)}`)).json().tickets;
      assert.ok(mine.some((ticket: { id: string }) => ticket.id === created.id), `A should find "${query}"`);
      const theirs = await get(b, `/v1/agent/search?q=${encodeURIComponent(query)}`);
      assert.equal(theirs.statusCode, 200);
      assert.deepEqual(theirs.json().tickets, [], `B must not find "${query}"`);
    }
  });

  test("characters with special meaning in patterns are treated as text", async () => {
    const response = await get(b, `/v1/agent/search?q=${encodeURIComponent("%_")}`);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json().tickets, []);
  });
});

describe("saved replies", () => {
  test("belong to one workspace", async () => {
    const created = await post(a, "/v1/agent/saved-replies", { title: `Greeting ${unique()}`, body: "Hello from A" });
    assert.equal(created.statusCode, 201, created.body);
    const id = created.json().id;

    const listedByA = (await get(a, "/v1/agent/saved-replies")).json().saved_replies;
    assert.ok(listedByA.some((reply: { id: string }) => reply.id === id));
    assert.deepEqual((await get(b, "/v1/agent/saved-replies")).json().saved_replies, []);

    const deletedByB = await app.inject({
      method: "DELETE",
      url: `/v1/agent/saved-replies/${id}`,
      headers: { cookie: b.cookie },
    });
    assert.equal(deletedByB.statusCode, 404);

    const duplicate = await post(a, "/v1/agent/saved-replies", { title: created.json().title, body: "Again" });
    assert.equal(duplicate.statusCode, 409);
  });
});

describe("live push and presence", () => {
  function collect(workspaceId: string) {
    const events: StreamEvent[] = [];
    const unsubscribe = hub.subscribe(workspaceId, (event) => events.push(event));
    return { events, unsubscribe };
  }

  test("a new event signals the workspace it belongs to, and no other", async () => {
    const forA = collect(a.workspaceId);
    const forB = collect(b.workspaceId);
    try {
      await createTicket(a, `push-${unique()}`);
      const deadline = Date.now() + 3000;
      while (forA.events.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.ok(forA.events.some((event) => event.type === "changed"), "A is told something changed");
      assert.deepEqual(forB.events, []);
    } finally {
      forA.unsubscribe();
      forB.unsubscribe();
    }
  });

  test("presence is shared inside a workspace and cannot be set on another workspace's ticket", async () => {
    const forA = collect(a.workspaceId);
    const forB = collect(b.workspaceId);
    try {
      const intrusion = await post(b, `/v1/agent/tickets/${ticketInA.id}/presence`, { state: "viewing" });
      assert.equal(intrusion.statusCode, 404);

      const viewing = await post(a, `/v1/agent/tickets/${ticketInA.id}/presence`, { state: "typing" });
      assert.equal(viewing.statusCode, 200);
      assert.deepEqual(
        viewing.json().viewers.map((viewer: { state: string }) => viewer.state),
        ["typing"],
      );
      assert.ok(forA.events.some((event) => event.type === "presence" && event.ticket_id === ticketInA.id));
      assert.deepEqual(forB.events, []);

      const left = await post(a, `/v1/agent/tickets/${ticketInA.id}/presence`, { state: "left" });
      assert.deepEqual(left.json().viewers, []);
    } finally {
      forA.unsubscribe();
      forB.unsubscribe();
    }
  });

  test("the event stream needs a session", async () => {
    assert.equal((await app.inject({ url: "/v1/agent/stream" })).statusCode, 401);
  });
});
