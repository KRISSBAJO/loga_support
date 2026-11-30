import { loadRootEnv } from "@logaxp/db";

// Sends a handful of sample alerts to a connected app, as Grafana would, so
// the alert cards, pages and phone notifications can be seen for real.
//
//   SAMPLE_APP_SECRET   the connected app's secret (shown once when it is connected)
//   SAMPLE_API_URL      where to send them; defaults to the local API
//
//   npx tsx src/dev/sampleAlerts.ts            fire the set
//   npx tsx src/dev/sampleAlerts.ts resolve    resolve what the last run fired
//
// The secret is read from the environment and never printed.

loadRootEnv();
const secret = process.env.SAMPLE_APP_SECRET?.trim();
const base = (process.env.SAMPLE_API_URL?.trim() || "http://127.0.0.1:4300").replace(/\/+$/, "");
if (!secret) {
  console.error("Set SAMPLE_APP_SECRET in .env to the connected app's secret first.");
  process.exit(1);
}

const SAMPLES = [
  { key: "cage-door", title: "Cage door interlock fault, shaft B", severity: "critical", service: "shaft-b", detail: "Interlock reads open while the cage is moving." },
  { key: "brake-temp", title: "Hoist 3 brake temperature rising", severity: "high", service: "hoist-3", detail: "Brake drum at 142°C and climbing for 6 minutes." },
  { key: "voltage-dip", title: "Hoist 1 supply voltage dip", severity: "warning", service: "hoist-1", detail: "Supply dropped to 372 V twice in the last 10 minutes." },
  { key: "report", title: "Weekly inspection report is ready", severity: "info", service: "reports", detail: "7 hoists checked, 1 item open." },
];
const resolving = process.argv[2] === "resolve";

for (const sample of SAMPLES) {
  const status = resolving ? "resolved" : "firing";
  const response = await fetch(`${base}/v1/app-events`, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({
      receiver: "logarelay",
      status,
      alerts: [
        {
          status,
          labels: { alertname: sample.key, severity: sample.severity, service: sample.service, env: "staging" },
          annotations: { summary: sample.title, description: sample.detail },
          startsAt: new Date(Date.now() - 60_000).toISOString(),
          endsAt: resolving ? new Date().toISOString() : "0001-01-01T00:00:00Z",
          // The same each run, so a second run adds to the same alerts instead of making new ones.
          fingerprint: `sample-${sample.key}`,
        },
      ],
    }),
  });
  console.log(`${status.padEnd(8)} ${sample.severity.padEnd(8)} ${sample.title} -> ${response.status}`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
}
