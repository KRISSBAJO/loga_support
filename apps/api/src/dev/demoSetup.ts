import { createPool, loadRootEnv, requestScope, requireEnv, withWorkspace } from "@logaxp/db";
import { enableEmployeeDesk, saveEmployee, submitServiceRequest } from "../services/employeeDesk.ts";
import { randomToken } from "../lib/secrets.ts";
import { provisionWorkspace } from "../provision.ts";
import { createSavedReply } from "../services/desk.ts";
import { createIncident, postUpdate } from "../services/incidents.ts";
import { acknowledgeAlert, assignAlert, receive } from "../services/alerts.ts";
import { createChannel, createPost, pinPost, type Viewer } from "../services/channels.ts";
import { incidentFromAlert } from "../services/incidents.ts";
import { createIntegration, saveRule } from "../services/integrations.ts";
import { createArticle, updateArticle } from "../services/knowledge.ts";
import { saveView } from "../services/views.ts";
import { createOrganization, setContactOrganization } from "../services/organizations.ts";
import { createRole } from "../services/roles.ts";
import { assignTicket, createTicket, postStaffMessage, resolveTicket, setPriority, type Priority } from "../services/tickets.ts";

// Creates the public demo workspace: a made-up ferry company with a working
// desk's worth of requests, articles, an incident and a customer organization.
//
//   pnpm demo:setup
//
// Run once. It stops if a demo already exists. Nobody can sign in to the
// workspace with a password: its people have random ones that are thrown
// away here. Visitors come in through "View demo"; whoever looks after the
// demo signs in with an emailed link as DEMO_ADMIN_EMAIL, if that is set to a
// real address.

loadRootEnv();
const ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
const appPool = createPool(requireEnv("DATABASE_APP_URL"));
const slug = process.env.DEMO_WORKSPACE_SLUG ?? "demo";
const adminEmail = process.env.DEMO_ADMIN_EMAIL ?? "owner@demo.invalid";
const unusable = () => randomToken(32);

interface Sample {
  customer: { id: string; email: string; name: string };
  category?: string;
  subject: string;
  body: string;
  context: { booking_reference: string; route: string; payment_status: string; app_version: string };
  /** How long ago it arrived, in hours. */
  age: number;
  priority?: Priority;
  owner?: string;
  note?: string;
  reply?: string;
  resolve?: string;
}

const amara = { id: "tw-1001", email: "amara.obi@brightwater.example", name: "Amara Obi" };
const samples: Sample[] = [
  {
    customer: amara,
    category: "payment",
    subject: "Charged twice for the 08:15 to Port Elliot",
    body: "I booked two seats on the 08:15 crossing and my bank shows the payment twice. Could one of them be refunded?",
    context: { booking_reference: "TW-48213", route: "Harbour Quay to Port Elliot", payment_status: "captured", app_version: "5.2.0" },
    age: 5,
    priority: "high",
    owner: "tunde",
    note: "Payment provider shows one capture and one authorisation hold. The hold should drop off by itself; checking with Payments before I tell the customer.",
    reply: "Hi Amara, thanks for telling us. I can see one completed payment for booking TW-48213. Could you tell me the date and amount of the second charge on your statement?",
  },
  {
    customer: { id: "tw-1002", email: "daniel.mensah@example.com", name: "Daniel Mensah" },
    category: "accessibility",
    subject: "Is there step-free boarding at Harbour Quay?",
    body: "My mother uses a wheelchair. Is there step-free access from the car park to the ferry at Harbour Quay?",
    context: { booking_reference: "TW-48377", route: "Harbour Quay to Gull Island", payment_status: "captured", app_version: "5.2.0" },
    age: 2,
  },
  {
    customer: { id: "tw-1003", email: "lena.hoffmann@example.com", name: "Lena Hoffmann" },
    subject: "Ticket email never arrived",
    body: "I paid for Saturday's crossing yesterday but have not received my ticket email.",
    context: { booking_reference: "TW-47990", route: "Port Elliot to Harbour Quay", payment_status: "captured", app_version: "5.1.4" },
    age: 30,
    owner: "kemi",
    reply: "Hi Lena, I have sent your ticket again to this address. It is also under Bookings in the app.",
    resolve: "Ticket email resent",
  },
  {
    customer: { id: "tw-1004", email: "yusuf.bello@example.com", name: "Yusuf Bello" },
    subject: "Can I change the name on a booking?",
    body: "I booked for a friend who can no longer travel. Can someone else use the ticket?",
    context: { booking_reference: "TW-48402", route: "Harbour Quay to Port Elliot", payment_status: "captured", app_version: "5.2.0" },
    age: 9,
    priority: "low",
  },
  {
    customer: { id: "tw-1005", email: "priya.nair@example.com", name: "Priya Nair" },
    category: "sailing",
    subject: "Is the 17:40 to Gull Island running today?",
    body: "The app says delayed with no time. I have a connection to make. Is the 17:40 still going?",
    context: { booking_reference: "TW-48511", route: "Harbour Quay to Gull Island", payment_status: "captured", app_version: "5.2.0" },
    age: 1,
    priority: "urgent",
    owner: "kemi",
  },
  {
    customer: { id: "tw-1006", email: "tom.egan@example.com", name: "Tom Egan" },
    category: "sailing",
    subject: "17:40 delayed, will I get a refund?",
    body: "If the 17:40 does not sail tonight, how do I get my money back?",
    context: { booking_reference: "TW-48519", route: "Harbour Quay to Gull Island", payment_status: "captured", app_version: "5.1.4" },
    age: 1,
    priority: "high",
  },
  {
    customer: amara,
    subject: "Booking for a school group of 34",
    body: "We would like to bring 34 pupils and four teachers to Gull Island on the 12th. Is there a group rate, and can we pay by invoice?",
    context: { booking_reference: "TW-48102", route: "Harbour Quay to Gull Island", payment_status: "pending", app_version: "5.2.0" },
    age: 50,
    owner: "tunde",
    reply: "Hi Amara, yes: groups of 20 or more travel at the group rate and we can invoice the school. I have put a hold on 38 seats for the 12th. Could you confirm the invoice address?",
  },
  {
    customer: { id: "tw-1007", email: "sofia.rossi@example.com", name: "Sofia Rossi" },
    category: "payment",
    subject: "Card declined but money has left my account",
    body: "The app said my card was declined, so I have no ticket, but my bank shows the money as taken.",
    context: { booking_reference: "TW-48560", route: "Port Elliot to Harbour Quay", payment_status: "failed", app_version: "5.2.0" },
    age: 20,
    priority: "high",
  },
  {
    customer: { id: "tw-1008", email: "ben.carter@example.com", name: "Ben Carter" },
    subject: "Left a blue rucksack on the Saturday crossing",
    body: "I left a blue rucksack under a seat on the upper deck on Saturday afternoon. Has anything been handed in?",
    context: { booking_reference: "TW-47711", route: "Gull Island to Harbour Quay", payment_status: "captured", app_version: "5.1.4" },
    age: 74,
    owner: "tunde",
    reply: "Hi Ben, a blue rucksack was handed in at Harbour Quay on Saturday evening. It is at the ticket office, open 7am to 7pm. Please bring some ID when you collect it.",
    resolve: "Lost property found",
  },
];

const articles = [
  {
    title: "How do I get a refund?",
    section: "Payments",
    body: "You can cancel up to two hours before sailing for a full refund.\n\n1. Open **Bookings** in the app.\n2. Choose the booking and tap **Cancel booking**.\n3. The refund goes back to the card you paid with, usually within five working days.\n\nIf a sailing is cancelled by us, you are refunded automatically and do not need to do anything.",
  },
  {
    title: "Where is my ticket email?",
    section: "Bookings",
    body: "Your ticket is sent to the email address on your booking within a few minutes of paying.\n\n- Check your spam or junk folder.\n- Your ticket is also under **Bookings** in the app, and can be shown at the gate from there.\n\nStill missing after an hour? Start a request and we will send it again.",
  },
  {
    title: "Step-free access at our terminals",
    section: "Accessibility",
    body: "Harbour Quay and Port Elliot have step-free boarding from the car park to the passenger deck. Gull Island has a ramp that our crew put in place on request.\n\nTell us when you book, or at the ticket office when you arrive, and a member of the crew will meet you.",
  },
  {
    title: "Changing the name or date on a booking",
    section: "Bookings",
    body: "You can change the date of a booking for free up to two hours before sailing, from **Bookings** in the app.\n\nA ticket can be used by someone else: it is checked by its code, not by name. For group bookings, tell us the final numbers the day before.",
  },
];

/**
 * The employee side of the demo: the starter services, three members of staff
 * of the made-up company, and a few of their requests, one waiting for a
 * manager's approval. Safe to run on a demo that already has it.
 */
async function addEmployeeDesk(workspaceId: string): Promise<boolean> {
  const state = await ownerPool.query<{ on: boolean; admin: string; visitor: string }>(
    `SELECT w.employee_desk AS on,
            (SELECT m.id FROM staff_memberships m WHERE m.workspace_id = w.id AND m.role = 'admin' ORDER BY m.created_at LIMIT 1) AS admin,
            (SELECT m.id FROM staff_memberships m WHERE m.workspace_id = w.id AND m.demo_visitor LIMIT 1) AS visitor
       FROM workspaces w WHERE w.id = $1`,
    [workspaceId],
  );
  const { on, admin, visitor } = state.rows[0]!;
  if (on) return false;
  const actor = { workspaceId, membershipId: admin };

  const staff = await withWorkspace(
    appPool,
    workspaceId,
    async (tx) => {
      await enableEmployeeDesk(tx, actor);
      const manager = await saveEmployee(tx, actor, null, { name: "Grace Adeyemi", email: "grace.adeyemi@tidewater.example", department: "Operations" });
      const femi = await saveEmployee(tx, actor, null, { name: "Femi Okoro", email: "femi.okoro@tidewater.example", department: "Terminals", managerId: manager.id });
      const mei = await saveEmployee(tx, actor, null, { name: "Mei Tanaka", email: "mei.tanaka@tidewater.example", department: "Crew", managerId: manager.id });
      // Every agent, and the visitor, works the employee desk and its services too, so the visitor sees it as staff do.
      await tx.query("UPDATE staff_memberships SET desks = ARRAY['customer', 'employee'] WHERE deactivated_at IS NULL");
      await tx.query(
        `INSERT INTO service_staff (workspace_id, service_id, membership_id)
         SELECT s.workspace_id, s.id, $1 FROM services s WHERE NOT s.confidential ON CONFLICT DO NOTHING`,
        [visitor],
      );
      await tx.query(
        `INSERT INTO team_memberships (workspace_id, team_id, membership_id)
         SELECT t.workspace_id, t.id, $1 FROM teams t WHERE t.desk = 'employee' ON CONFLICT DO NOTHING`,
        [visitor],
      );
      const detail = async (employeeId: string) =>
        (
          await tx.query<{ contact_id: string; application_id: string; environment_id: string }>(
            `SELECT e.contact_id, a.id AS application_id, (SELECT v.id FROM environments v WHERE v.application_id = a.id LIMIT 1) AS environment_id
               FROM employees e, applications a WHERE e.id = $1 AND a.slug = 'employee-portal'`,
            [employeeId],
          )
        ).rows[0]!;
      const services = await tx.query<{ id: string; name: string }>("SELECT id, name FROM services");
      return { femi: { id: femi.id, ...(await detail(femi.id)) }, mei: { id: mei.id, ...(await detail(mei.id)) }, services: services.rows };
    },
    { unscoped: true },
  );

  // Their requests are made as they would make them: on the employee desk, as themselves.
  const service = (name: string) => staff.services.find((entry) => entry.name === name)!.id;
  const as = (who: { id: string; contact_id: string; application_id: string; environment_id: string }) => ({
    workspaceId,
    sessionId: "00000000-0000-0000-0000-000000000000",
    contactId: who.contact_id,
    applicationId: who.application_id,
    environmentId: who.environment_id,
    verifiedEmail: null,
    embedded: false,
    employeeId: who.id,
  });
  await requestScope.run({ workspaceId, desk: "employee" }, () =>
    withWorkspace(appPool, workspaceId, async (tx) => {
      await submitServiceRequest(tx, as(staff.femi), {
        serviceId: service("New laptop or equipment"),
        values: { what: "A rugged tablet for the Harbour Quay gate", why: "The current one will not hold a charge, and boarding checks are slow without it.", needed_by: new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10) },
      });
      await submitServiceRequest(tx, as(staff.mei), {
        serviceId: service("Something is not working"),
        values: { what: "Crew rota app signs me out", details: "Since yesterday morning it signs me out every few minutes on my phone. It is fine on the office computer." },
      });
      await submitServiceRequest(tx, as(staff.femi), {
        serviceId: service("Something is not working"),
        values: { what: "Ticket printer at Port Elliot", details: "Prints blank tickets since this morning's paper change. We are writing them by hand." },
      });
      await tx.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE status = 'pending'");
    }),
  );
  return true;
}

/**
 * Gives a demo workspace its channels, a connected app and alerts: what a
 * visitor sees under Team, Channels and Team, Alerts. Does nothing to a demo
 * that already has a channel. Returns whether it added them.
 */
async function addCollaboration(workspaceId: string): Promise<boolean> {
  const found = await ownerPool.query<{ channels: number; people: { id: string; name: string; role: "admin" | "agent" }[]; teams: { id: string; name: string }[] }>(
    `SELECT (SELECT count(*)::int FROM channels c WHERE c.workspace_id = w.id) AS channels,
            (SELECT json_agg(json_build_object('id', m.id, 'name', m.display_name, 'role', m.role))
               FROM staff_memberships m WHERE m.workspace_id = w.id AND m.deactivated_at IS NULL AND NOT m.demo_visitor) AS people,
            (SELECT json_agg(json_build_object('id', t.id, 'name', t.name)) FROM teams t WHERE t.workspace_id = w.id) AS teams
       FROM workspaces w WHERE w.id = $1`,
    [workspaceId],
  );
  const state = found.rows[0]!;
  if (state.channels > 0) return false;
  // The demo's people, by first name. A demo edited since it was made may have lost one: the administrator stands in.
  const admin = state.people.find((person) => person.role === "admin")!;
  const who = (name: string): Viewer => {
    const person = state.people.find((entry) => entry.name.startsWith(name)) ?? admin;
    return { workspaceId, membershipId: person.id, role: person.role };
  };
  const [ngozi, tunde, kemi, ola] = [who("Ngozi"), who("Tunde"), who("Kemi"), who("Ola")];
  const at = (viewer: Viewer) => `@[${state.people.find((person) => person.id === viewer.membershipId)!.name.split(" ")[0]}](member:${viewer.membershipId})`;
  const team = (name: string) => state.teams.find((entry) => entry.name === name)?.id ?? null;
  const inside = <T>(work: Parameters<typeof withWorkspace<T>>[2]) => withWorkspace(appPool, workspaceId, work);
  const say = (viewer: Viewer, channelId: string, body: string, extra: { parentId?: string; ticketId?: string } = {}) => createPost(appPool, viewer, channelId, { body, ...extra });
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  // ---- Channels, and people talking in them ----
  const terminals = await inside((tx) => createChannel(tx, kemi, { name: "terminal-ops", topic: "Harbour Quay, Port Elliot and Gull Island: what is happening on the ground", kind: "team", team_id: team("Sailings and terminals"), member_ids: [ola.membershipId, ngozi.membershipId, tunde.membershipId] }));
  const payments = await inside((tx) => createChannel(tx, tunde, { name: "payments-help", topic: "Refunds, double charges and anything the payment provider is doing", kind: "team", team_id: team("Payments"), member_ids: [ngozi.membershipId, kemi.membershipId] }));
  const general = await inside((tx) => createChannel(tx, ngozi, { name: "general", topic: "Announcements and anything that fits nowhere else", kind: "cross", member_ids: [tunde.membershipId, kemi.membershipId, ola.membershipId] }));

  const welcome = await say(ngozi, general.id, "Welcome to the team channels. Requests stay in the inbox; this is where we talk about them. Type @ to mention someone, and reply in a thread to keep things together.");
  await inside((tx) => pinPost(tx, ngozi, welcome.id, true));
  await say(ola, general.id, "Reminder: the winter timetable starts on Monday. The Gull Island evening crossing moves to 17:10.");

  const charged = await ownerPool.query<{ id: string }>("SELECT id FROM tickets WHERE workspace_id = $1 AND subject ILIKE 'Charged twice%' LIMIT 1", [workspaceId]);
  const asked = await say(tunde, payments.id, `${at(ngozi)} this one was charged twice for the same crossing. Do we refund the second charge straight away, or wait for the provider to reverse it?`, charged.rows[0] ? { ticketId: charged.rows[0].id } : {});
  await say(ngozi, payments.id, "Refund it now. The provider's reversal can take five working days and the customer should not wait for our paperwork.", { parentId: asked.id });
  await say(tunde, payments.id, "Done, and I have told them it will show within three days.", { parentId: asked.id });
  await say(kemi, payments.id, "For next time: is that the rule for every double charge, or only when it is the same crossing?", { parentId: asked.id });

  await say(ola, terminals.id, "Morning. Ramp 2 at Harbour Quay is back in use after yesterday's inspection.");
  await say(kemi, terminals.id, `${at(ola)} thanks. Port Elliot are still writing tickets by hand while their printer is out.`);

  // ---- A connected app, as an administrator would set one up ----
  const monitoring = await inside((tx) =>
    createIntegration(tx, ngozi, { kind: "monitoring", name: "Harbour Systems", icon: "grafana", description: "Monitoring for the terminals, the booking engine and the ticket gates.", channel_ids: [terminals.id], escalate_after_minutes: 30 }),
  );
  const bookings = await inside((tx) =>
    createIntegration(tx, ngozi, { kind: "events", name: "Booking engine", icon: "ticket", description: "What the booking engine reports about payments.", channel_ids: [payments.id], allowed_events: ["payment.failed", "payment.recovered"], allowed_fields: ["provider", "route"] }),
  );
  await inside((tx) =>
    saveRule(tx, ngozi, bookings.id, null, {
      name: "Payments failing at a provider",
      event: "payment.failed",
      group_by: ["provider"],
      threshold: 4,
      window_minutes: 15,
      severity: "high",
      title: "{count} payments failed at {provider}",
      resolve_event: "payment.recovered",
      quiet_minutes: 60,
    }),
  );

  // ---- What the apps reported ----
  const source = { workspaceId, integrationId: monitoring.id };
  const alert = (status: "firing" | "resolved", key: string, title: string, severity: string, service: string, startedMinutesAgo: number, endedMinutesAgo?: number, labels: Record<string, string> = {}) =>
    receive(appPool, source, {
      status,
      externalURL: "https://monitoring.tidewater.example",
      alerts: [
        {
          status,
          fingerprint: key,
          labels: { alertname: key, severity, service, env: "production", ...labels },
          annotations: { summary: title },
          startsAt: minutesAgo(startedMinutesAgo),
          endsAt: endedMinutesAgo === undefined ? "0001-01-01T00:00:00Z" : minutesAgo(endedMinutesAgo),
          generatorURL: `https://monitoring.tidewater.example/alerting/${key}/view`,
        },
      ],
    });
  const idOf = (received: Awaited<ReturnType<typeof receive>>) => received.results[0]!.alert_id!;

  // Over and done with, earlier today.
  await alert("firing", "booking-latency", "Booking engine responding slowly", "warning", "booking-engine", 190, undefined, { p95: "4.2 s", threshold: "2 s" });
  await alert("resolved", "booking-latency", "Booking engine responding slowly", "warning", "booking-engine", 190, 160);
  // Came back after it had cleared.
  await alert("firing", "gate-offline-pe", "Ticket gate 3 at Port Elliot is offline", "high", "ticket-gates", 300, undefined, { terminal: "Port Elliot", gate: "3" });
  await alert("resolved", "gate-offline-pe", "Ticket gate 3 at Port Elliot is offline", "high", "ticket-gates", 300, 240);
  const gate = idOf(await alert("firing", "gate-offline-pe", "Ticket gate 3 at Port Elliot is offline", "high", "ticket-gates", 48, undefined, { terminal: "Port Elliot", gate: "3" }));
  // Someone is on this one.
  const printer = idOf(await alert("firing", "printer-pe", "Ticket printer at Port Elliot not responding", "warning", "ticket-printers", 95, undefined, { terminal: "Port Elliot", last_seen: "09:12" }));
  // The serious one, with nobody on it yet.
  const wind = idOf(await alert("firing", "wind-gull-island", "Wind above sailing limit at Gull Island", "critical", "weather-station", 22, undefined, { station: "Gull Island pier", gust: "47 kn", limit: "40 kn" }));
  await alert("firing", "ais-feed", "Vessel position feed delayed", "info", "ais-feed", 12, undefined, { delay: "95 s" });

  await inside((tx) => acknowledgeAlert(tx, { workspaceId, membershipId: kemi.membershipId, displayName: "Kemi" }, printer, true));
  await inside((tx) => assignAlert(tx, kemi, printer, ola.membershipId));
  const printerPost = await ownerPool.query<{ id: string }>("SELECT post_id::text AS id FROM alerts WHERE id = $1", [printer]);
  if (printerPost.rows[0]?.id) {
    await say(ola, terminals.id, "Engineer is booked for 14:00. Until then Port Elliot write tickets by hand and we scan them at boarding.", { parentId: printerPost.rows[0].id });
  }
  await inside((tx) => acknowledgeAlert(tx, { workspaceId, membershipId: ola.membershipId, displayName: "Ola" }, gate, true));

  // The wind alert is why the 17:40 is held: it is made an incident, with a lead and a channel of its own.
  const incident = await inside((tx) => incidentFromAlert(tx, ngozi, wind, { title: "High winds at Gull Island", leadId: kemi.membershipId }));
  const incidentChannel = (incident as unknown as { channel: { id: string } | null }).channel;
  if (incidentChannel) {
    await say(kemi, incidentChannel.id, "Harbour master reviews at 18:30. Holding the 17:40 at Harbour Quay until then.");
    await say(ola, incidentChannel.id, `${at(kemi)} passengers at the quay have been told. Twelve have asked about refunds so far.`);
  }

  // Payments failing at one provider: four in a quarter of an hour is one alert, not four.
  for (let n = 1; n <= 5; n += 1) {
    await receive(appPool, { workspaceId, integrationId: bookings.id }, { event: "payment.failed", id: `demo-pay-${n}`, occurred_at: minutesAgo(38 - n * 3), fields: { provider: "Northbank", route: n % 2 ? "Port Elliot" : "Gull Island" } });
  }
  await receive(appPool, { workspaceId, integrationId: bookings.id }, { text: "Daily summary: 412 bookings, 9 refunds, 5 failed payments." });

  // ---- Views a team would keep ----
  await inside((tx) => saveView(tx, ngozi, "customer", null, { name: "Unacknowledged alerts", record: "alerts", shared: true, filters: { state: "unacknowledged" }, sort: "severity" }));
  await inside((tx) => saveView(tx, ngozi, "customer", null, { name: "My requests, due soonest", record: "requests", shared: true, filters: { assignee: "me" }, sort: "due" }));
  const paymentsTeam = team("Payments");
  if (paymentsTeam) await inside((tx) => saveView(tx, tunde, "customer", null, { name: "Waiting on Payments", record: "requests", shared: true, filters: { team_id: paymentsTeam, waiting_on: "team" }, sort: "due" }));

  // The visitor is in every channel, so they are under "Your channels" and not behind a Join button they cannot press.
  await ownerPool.query(
    `INSERT INTO channel_members (workspace_id, channel_id, membership_id, last_read_post_id)
     SELECT c.workspace_id, c.id, m.id, COALESCE((SELECT max(p.id) FROM channel_posts p WHERE p.channel_id = c.id), 0)
       FROM channels c JOIN staff_memberships m ON m.workspace_id = c.workspace_id AND m.demo_visitor
      WHERE c.workspace_id = $1
     ON CONFLICT DO NOTHING`,
    [workspaceId],
  );

  // Nobody in the demo is real, so nothing waits in anyone's Activity, and the posts are spread over the morning.
  await ownerPool.query("DELETE FROM activity_items WHERE workspace_id = $1", [workspaceId]);
  await ownerPool.query(
    `WITH ordered AS (
       SELECT p.id, row_number() OVER (ORDER BY p.id) AS place, count(*) OVER () AS total
         FROM channel_posts p WHERE p.workspace_id = $1 AND p.integration_id IS NULL AND p.app_event IS NULL)
     UPDATE channel_posts p SET created_at = now() - interval '6 hours' + (interval '5 hours' * (o.place::float8 / o.total))
       FROM ordered o WHERE p.id = o.id`,
    [workspaceId],
  );
  // What an app posted is dated when the app says it happened.
  await ownerPool.query(
    `UPDATE channel_posts p SET created_at = CASE WHEN p.parent_id IS NULL THEN a.first_fired_at WHEN p.app_event = 'resolved' THEN COALESCE(a.resolved_at, p.created_at) ELSE p.created_at END
       FROM alerts a WHERE a.id = p.alert_id AND p.workspace_id = $1 AND p.integration_id IS NOT NULL`,
    [workspaceId],
  );
  return true;
}

try {
  const existing = await ownerPool.query<{ id: string; demo: boolean }>("SELECT id, demo FROM workspaces WHERE demo OR slug = $1", [slug]);
  if (existing.rows[0]) {
    // A demo made before a feature existed is brought up to date; one that has it already is left alone.
    const desk = existing.rows[0].demo && (await addEmployeeDesk(existing.rows[0].id));
    const collaboration = existing.rows[0].demo && (await addCollaboration(existing.rows[0].id));
    if (desk || collaboration) {
      console.log(`The demo workspace already existed. Added: ${[desk ? "its employee desk" : null, collaboration ? "channels, two connected apps, alerts, an incident from an alert and shared views" : null].filter(Boolean).join("; ")}.`);
    } else {
      console.log(`A demo workspace, or one at "${slug}", already exists. Nothing changed.`);
    }
    process.exit(0);
  }

  const people = { admin: adminEmail, tunde: "tunde@demo.invalid", kemi: "kemi@demo.invalid", ola: "ola@demo.invalid", visitor: "visitor@demo.invalid" };
  const workspace = await provisionWorkspace(ownerPool, {
    slug,
    name: "Tidewater Ferries",
    ticketPrefix: "TWF",
    staff: [
      { email: people.admin, displayName: "Ngozi (Admin)", role: "admin", password: unusable() },
      { email: people.tunde, displayName: "Tunde", role: "agent", password: unusable() },
      { email: people.kemi, displayName: "Kemi", role: "agent", password: unusable() },
      { email: people.ola, displayName: "Ola", role: "agent", password: unusable() },
      { email: people.visitor, displayName: "You (demo visitor)", role: "agent", password: unusable() },
    ],
    teams: [
      { name: "Payments", members: [people.tunde, people.admin], routes: ["payment"] },
      { name: "Sailings and terminals", members: [people.kemi, people.ola], routes: ["sailing", "accessibility"] },
      { name: "General", isFallback: true, members: [people.tunde, people.kemi, people.ola] },
    ],
    application: {
      name: "Tidewater app",
      slug: "tidewater-app",
      contextFields: [
        { key: "booking_reference", label: "Booking reference", valueType: "string" },
        { key: "route", label: "Route", valueType: "string" },
        { key: "payment_status", label: "Payment status", valueType: "string" },
        { key: "app_version", label: "App version", valueType: "string" },
      ],
    },
    sandboxApiKey: `lxp_sk_sandbox_${randomToken(24)}`,
    secretsKey: requireEnv("SECRETS_KEY"),
  });

  const admin = workspace.memberships[people.admin]!;
  const actor = { workspaceId: workspace.workspaceId, membershipId: admin };
  const ticketIds: Record<string, string> = {};

  await withWorkspace(appPool, workspace.workspaceId, async (tx) => {
    // The visitor can open everything an agent sees, reports included, and has no permission to change any of it.
    const role = await createRole(tx, actor, { name: "Demo visitor", description: "Looks, and does not touch.", permissions: ["reports.view"] });
    await tx.query("UPDATE staff_memberships SET custom_role_id = $2 WHERE id = $1", [workspace.memberships[people.visitor], role.id]);

    for (const sample of samples) {
      const ticket = await createTicket(tx, {
        workspaceId: workspace.workspaceId,
        applicationId: workspace.applicationId,
        environmentId: workspace.sandboxEnvironmentId,
        contextSource: "server_api",
        channel: "api",
        actor: { type: "system", id: null },
        customer: { externalUserId: sample.customer.id, email: sample.customer.email, name: sample.customer.name },
        category: sample.category,
        subject: sample.subject,
        body: sample.body,
        verifiedContext: sample.context,
      });
      ticketIds[sample.subject] = ticket.id;
      const owner = sample.owner ? workspace.memberships[people[sample.owner as keyof typeof people]]! : null;
      if (sample.priority) await setPriority(tx, { workspaceId: workspace.workspaceId, ticketId: ticket.id, membershipId: admin, priority: sample.priority });
      if (owner) await assignTicket(tx, { workspaceId: workspace.workspaceId, ticketId: ticket.id, actorMembershipId: owner, assigneeId: owner });
      const author = owner ?? admin;
      if (sample.note) await postStaffMessage(tx, { workspaceId: workspace.workspaceId, ticketId: ticket.id, membershipId: author, visibility: "internal", body: sample.note });
      if (sample.reply) await postStaffMessage(tx, { workspaceId: workspace.workspaceId, ticketId: ticket.id, membershipId: author, visibility: "public", body: sample.reply });
      if (sample.resolve) await resolveTicket(tx, workspace.workspaceId, ticket.id, author, sample.resolve);
    }

    for (const article of articles) {
      const created = await createArticle(tx, actor, article);
      await updateArticle(tx, actor, created.id, { status: "published" });
    }
    await createArticle(tx, actor, { title: "Travelling with a bicycle", section: "On board", body: "Draft: bikes travel free on all routes. Spaces are limited on the Gull Island crossing." });

    await createSavedReply(tx, { workspaceId: workspace.workspaceId, membershipId: admin, title: "Ask for statement details", body: "Could you tell me the date and amount of the charge as it appears on your statement? That lets me match it to the payment on our side." });
    await createSavedReply(tx, { workspaceId: workspace.workspaceId, membershipId: admin, title: "Ticket email resent", body: "I have sent your ticket again to the email address on your booking. It is also under Bookings in the app." });

    // One problem, several customers: the delayed evening sailing.
    const incident = await createIncident(tx, actor, {
      title: "17:40 to Gull Island delayed by weather",
      summary: "High winds at Gull Island. The 17:40 is held at Harbour Quay until the harbour master clears it.",
      ticketIds: [ticketIds["Is the 17:40 to Gull Island running today?"]!, ticketIds["17:40 delayed, will I get a refund?"]!],
    });
    await postUpdate(tx, actor, incident.id, {
      audience: "customers",
      status: "identified",
      body: "The 17:40 to Gull Island is held at Harbour Quay because of high winds. We expect a decision from the harbour master by 18:30 and will write again then. If it does not sail, you will be refunded automatically.",
    });

    const school = await createOrganization(tx, actor, { name: "Brightwater Schools", domains: ["brightwater.example"], notes: "Group bookings each term. Pays by invoice, 30 days." });
    const contact = await tx.query<{ contact_id: string }>("SELECT contact_id FROM tickets WHERE id = $1", [ticketIds["Booking for a school group of 34"]]);
    await setContactOrganization(tx, actor, contact.rows[0]!.contact_id, school.id);

    // The demo's people are made up, so nobody is ever written to on its behalf. The sample replies
    // are recorded as delivered, as they would be in a real workspace, and the worker then leaves them alone.
    await tx.query("UPDATE notifications SET status = 'sent', sent_at = now() WHERE status = 'pending'");
    await tx.query("UPDATE staff_memberships SET notify_assigned = false, notify_customer_reply = false, notify_due_soon = false");
  });

  // What only the owner may do: mark the workspace and its visitors, and spread the requests over the last few days.
  const client = await ownerPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspace.workspaceId]);
    await client.query("UPDATE workspaces SET demo = true, demo_refreshed_at = now(), timezone = 'Europe/London' WHERE id = $1", [workspace.workspaceId]);
    await client.query("UPDATE staff_memberships SET demo_visitor = true WHERE id = $1", [workspace.memberships[people.visitor]]);
    await client.query(
      "UPDATE contacts SET demo_visitor = true WHERE workspace_id = $1 AND id = (SELECT contact_id FROM tickets WHERE id = $2)",
      [workspace.workspaceId, ticketIds["Charged twice for the 08:15 to Port Elliot"]],
    );
    for (const sample of samples) {
      const id = ticketIds[sample.subject]!;
      const back = `${sample.age} hours`;
      // Everything that happened on the request happened that much earlier; what is due stays ahead of now.
      await client.query(
        `UPDATE tickets SET created_at = created_at - $2::interval, updated_at = updated_at - ($2::interval / 2),
                first_response_at = first_response_at - ($2::interval / 2), resolved_at = resolved_at - ($2::interval / 3)
          WHERE id = $1`,
        [id, back],
      );
      // The first message is when it arrived; the rest are spread over the first half of the time since.
      await client.query(
        `WITH ordered AS (
           SELECT id, row_number() OVER (ORDER BY seq) - 1 AS place, count(*) OVER () AS total FROM messages WHERE ticket_id = $1
         )
         UPDATE messages m SET created_at = now() - $2::interval + ($2::interval / 2) * (o.place::float8 / o.total)
           FROM ordered o WHERE m.id = o.id`,
        [id, back],
      );
      await client.query("UPDATE ticket_events SET created_at = created_at - ($2::interval / 2) WHERE ticket_id = $1", [id, back]);
      await client.query("UPDATE ticket_events SET created_at = (SELECT created_at FROM tickets WHERE id = $1) WHERE ticket_id = $1 AND type = 'ticket.created'", [id]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  await addEmployeeDesk(workspace.workspaceId);
  await addCollaboration(workspace.workspaceId);

  console.log(`Created the demo workspace "Tidewater Ferries" at "${slug}": ${samples.length} requests, ${articles.length} published articles, one incident, one organization, three channels, two connected apps and their alerts.`);
  console.log("Visitors come in through View demo. Nothing they do is saved.");
  console.log(adminEmail.endsWith(".invalid") ? "Set DEMO_ADMIN_EMAIL before running this to have an administrator who can sign in and edit the demo." : `To edit the demo, sign in as ${adminEmail} with an emailed link.`);
} finally {
  await ownerPool.end();
  await appPool.end();
}
