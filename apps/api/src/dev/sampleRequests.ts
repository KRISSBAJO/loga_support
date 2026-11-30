import { loadRootEnv } from "@logaxp/db";

// Creates a handful of sample customer requests through the server API, the
// way a company's own backend would, so the inbox and the mobile app have
// something real to show.
//
//   SAMPLE_API_KEY   an API key from Settings, Applications (shown once when it is made)
//   SAMPLE_API_URL   where to send them; defaults to the local API
//
//   npx tsx src/dev/sampleRequests.ts
//
// Running it twice makes nothing twice: each request carries the same key
// each time. The API key is read from the environment and never printed.

loadRootEnv();
const key = process.env.SAMPLE_API_KEY?.trim();
const base = (process.env.SAMPLE_API_URL?.trim() || "http://127.0.0.1:4300").replace(/\/+$/, "");
if (!key) {
  console.error("Set SAMPLE_API_KEY in .env to an API key from Settings, Applications first.");
  process.exit(1);
}

const SAMPLES: { id: string; name: string; subject: string; body: string; priority?: "low" | "normal" | "high" | "urgent" }[] = [
  { id: "maya", name: "Maya Brooks", subject: "Card was charged twice for the same booking", body: "I booked two tickets for Saturday and my card shows the charge twice. Can one of them be refunded today?", priority: "urgent" },
  { id: "daniel", name: "Daniel Kim", subject: "Cannot reset my password", body: "The reset email never arrives. I have checked spam and tried three times this morning.", priority: "high" },
  { id: "ada", name: "Ada Obi", subject: "Missing booking confirmation", body: "I paid yesterday evening and have no confirmation email or ticket in my account." },
  { id: "sam", name: "Sam Cole", subject: "Is there a student discount?", body: "I am organising a trip for twelve students. Do you offer group or student pricing?", priority: "low" },
  { id: "priya", name: "Priya Nair", subject: "Change the name on a ticket", body: "My colleague can no longer attend. Can I put the ticket in someone else's name?" },
  { id: "tom", name: "Tom Egan", subject: "Refund for a cancelled event", body: "The Friday show was cancelled. When will the refund reach my account?", priority: "high" },
  { id: "amara", name: "Amara Obi", subject: "App crashes when I open my tickets", body: "Since the last update the app closes as soon as I tap My tickets. iPhone 15, latest iOS." },
  { id: "yusuf", name: "Yusuf Bello", subject: "Invoice has the wrong company address", body: "Our accounts team needs the invoice reissued with our new registered address." },
];

for (const sample of SAMPLES) {
  const response = await fetch(`${base}/v1/tickets`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "idempotency-key": `sample-request-${sample.id}` },
    body: JSON.stringify({
      customer: { external_user_id: `sample-${sample.id}`, email: `${sample.id}@example.com`, name: sample.name },
      subject: sample.subject,
      body: sample.body,
      ...(sample.priority ? { priority: sample.priority } : {}),
    }),
  });
  const answer = (await response.json().catch(() => null)) as { reference?: string; error?: { message?: string } } | null;
  console.log(`${String(response.status).padEnd(4)} ${(answer?.reference ?? answer?.error?.message ?? "").padEnd(12)} ${sample.subject}`);
}
