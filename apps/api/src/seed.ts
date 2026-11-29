import { createPool, loadRootEnv, requireEnv, withWorkspace } from "@logaxp/db";
import { provisionWorkspace, type ProvisionInput } from "./provision.ts";
import { createSavedReply } from "./services/desk.ts";
import { createTicket, postStaffMessage, resolveTicket } from "./services/tickets.ts";

// Development data: the Omoshow workspace with three realistic tickets, and a
// second workspace that exists to prove isolation. Safe to run once; it stops
// if the data is already there. Credentials come from .env, not from this file.

loadRootEnv();
const ownerPool = createPool(requireEnv("DATABASE_OWNER_URL"));
const appPool = createPool(requireEnv("DATABASE_APP_URL"));
const secretsKey = requireEnv("SECRETS_KEY");
const staffPassword = requireEnv("SEED_STAFF_PASSWORD");

const bookingFields: ProvisionInput["application"]["contextFields"] = [
  { key: "booking_reference", label: "Booking reference", valueType: "string" },
  { key: "event_name", label: "Event", valueType: "string" },
  { key: "payment_status", label: "Payment status", valueType: "string" },
  { key: "app_version", label: "App version", valueType: "string" },
];

try {
  const existing = await ownerPool.query("SELECT 1 FROM workspaces WHERE slug IN ('omoshow', 'demo-co')");
  if (existing.rowCount && existing.rowCount > 0) {
    console.log("Seed workspaces already exist. Nothing changed. To start over, run: pnpm db:reset");
    process.exit(0);
  }

  const omoshow = await provisionWorkspace(ownerPool, {
    slug: "omoshow",
    name: "Omoshow",
    ticketPrefix: "OMO",
    staff: [
      { email: "admin@omoshow.test", displayName: "Ngozi (Admin)", role: "admin", password: staffPassword },
      { email: "agent@omoshow.test", displayName: "Tunde", role: "agent", password: staffPassword },
      { email: "agent2@omoshow.test", displayName: "Kemi", role: "agent", password: staffPassword },
    ],
    teams: [
      { name: "Payments", members: ["agent@omoshow.test", "admin@omoshow.test"], routes: ["payment"] },
      { name: "Events and venues", members: ["agent2@omoshow.test"], routes: ["venue"] },
      { name: "General", isFallback: true, members: ["agent@omoshow.test", "agent2@omoshow.test"] },
    ],
    application: { name: "Omoshow", slug: "omoshow-app", contextFields: bookingFields },
    sandboxApiKey: requireEnv("SEED_OMOSHOW_API_KEY"),
    secretsKey,
  });

  const demo = await provisionWorkspace(ownerPool, {
    slug: "demo-co",
    name: "Demo Company",
    ticketPrefix: "DEM",
    staff: [{ email: "agent@demo.test", displayName: "Sam", role: "agent", password: staffPassword }],
    application: {
      name: "Demo App",
      slug: "demo-app",
      contextFields: [{ key: "order_id", label: "Order", valueType: "string" }],
    },
    sandboxApiKey: requireEnv("SEED_DEMO_API_KEY"),
    secretsKey,
  });

  const agent = omoshow.memberships["agent@omoshow.test"]!;
  const base = {
    workspaceId: omoshow.workspaceId,
    applicationId: omoshow.applicationId,
    environmentId: omoshow.sandboxEnvironmentId,
    contextSource: "server_api" as const,
    channel: "api" as const,
    actor: { type: "system" as const, id: null },
  };

  await withWorkspace(appPool, omoshow.workspaceId, async (tx) => {
    // 1. A payment issue, claimed, with a team-only note and a public reply.
    const payment = await createTicket(tx, {
      ...base,
      customer: { externalUserId: "omo-user-1001", email: "amara@example.com", name: "Amara Obi" },
      category: "payment",
      subject: "Charged twice for Harbour Jazz Night",
      body: "I booked two tickets for Harbour Jazz Night and my bank shows the payment twice. Can you refund one of them?",
      verifiedContext: {
        booking_reference: "OMS-48213",
        event_name: "Harbour Jazz Night",
        payment_status: "captured",
        app_version: "3.4.1",
      },
    });
    await postStaffMessage(tx, {
      workspaceId: omoshow.workspaceId,
      ticketId: payment.id,
      membershipId: agent,
      visibility: "internal",
      body: "Payment provider shows one capture and one authorisation hold. The hold should drop off by itself; confirming with Payments before I tell the customer.",
    });
    await postStaffMessage(tx, {
      workspaceId: omoshow.workspaceId,
      ticketId: payment.id,
      membershipId: agent,
      visibility: "public",
      body: "Hi Amara, thanks for flagging this. I can see one completed payment for booking OMS-48213. Could you tell me the date and amount of the second charge on your statement?",
    });

    // 2. A venue question nobody has picked up yet.
    await createTicket(tx, {
      ...base,
      customer: { externalUserId: "omo-user-1002", email: "daniel@example.com", name: "Daniel Mensah" },
      category: "venue",
      subject: "Is there step-free access at the venue?",
      body: "My mother uses a wheelchair. Is there step-free access to the seating for Riverside Comedy Hour?",
      verifiedContext: {
        booking_reference: "OMS-48377",
        event_name: "Riverside Comedy Hour",
        payment_status: "captured",
        app_version: "3.4.1",
      },
    });

    // 3. A resolved request.
    const resolved = await createTicket(tx, {
      ...base,
      customer: { externalUserId: "omo-user-1003", email: "lena@example.com", name: "Lena Hoffmann" },
      subject: "Ticket email never arrived",
      body: "I paid for Open Air Cinema yesterday but have not received my ticket email.",
      verifiedContext: {
        booking_reference: "OMS-47990",
        event_name: "Open Air Cinema",
        payment_status: "captured",
        app_version: "3.3.9",
      },
    });
    await postStaffMessage(tx, {
      workspaceId: omoshow.workspaceId,
      ticketId: resolved.id,
      membershipId: agent,
      visibility: "public",
      body: "Hi Lena, I have resent your ticket to this address. It is also under Bookings in the app.",
    });
    await resolveTicket(tx, omoshow.workspaceId, resolved.id, agent, "Ticket email resent");

    // 4. No category, so it lands in the fallback queue.
    await createTicket(tx, {
      ...base,
      customer: { externalUserId: "omo-user-1004", email: "yusuf@example.com", name: "Yusuf Bello" },
      subject: "Can I change the name on a booking?",
      body: "I booked for a friend who can no longer come. Can someone else use the ticket?",
      verifiedContext: {
        booking_reference: "OMS-48402",
        event_name: "Harbour Jazz Night",
        payment_status: "captured",
        app_version: "3.4.1",
      },
    });

    await createSavedReply(tx, {
      workspaceId: omoshow.workspaceId,
      membershipId: agent,
      title: "Ask for statement details",
      body: "Could you tell me the date and amount of the charge as it appears on your statement? That lets me match it to the payment on our side.",
    });
    await createSavedReply(tx, {
      workspaceId: omoshow.workspaceId,
      membershipId: agent,
      title: "Ticket email resent",
      body: "I have resent your ticket to the email address on your booking. It is also available under Bookings in the app.",
    });
  });

  await withWorkspace(appPool, demo.workspaceId, (tx) =>
    createTicket(tx, {
      workspaceId: demo.workspaceId,
      applicationId: demo.applicationId,
      environmentId: demo.sandboxEnvironmentId,
      contextSource: "server_api",
      channel: "api",
      actor: { type: "system", id: null },
      customer: { externalUserId: "demo-user-1", email: "pat@example.com", name: "Pat Rivera" },
      subject: "Order has not shipped",
      body: "My order was placed a week ago and still shows as processing.",
      verifiedContext: { order_id: "D-20931" },
    }),
  );

  console.log("Seeded two workspaces.");
  console.log("  omoshow  — sign in as admin@omoshow.test, agent@omoshow.test or agent2@omoshow.test");
  console.log("  demo-co  — sign in as agent@demo.test");
  console.log("  Password: the SEED_STAFF_PASSWORD value in .env");
} finally {
  await ownerPool.end();
  await appPool.end();
}
