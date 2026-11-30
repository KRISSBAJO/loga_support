import { useEffect, useState } from "react";
import { request, type InboxTicket, type Me } from "../lib/api.ts";
import { chooseDesk } from "../lib/desk.ts";

// The door to the public demo. Opening /demo signs the visitor in to the demo
// workspace, with no account and no questions, and takes them to the part of
// the desk they asked to see. What they can do there is decided by the server:
// they can open everything and change nothing.

const SCREENS = new Set(["reports", "knowledge", "incidents", "customers"]);

// The sign-in is one request and must be made once, whatever React does with effects.
let entering: Promise<string> | null = null;

async function enter(): Promise<string> {
  // Already in the demo (another topic was opened a moment ago): no need to come in again.
  const here = await request<Me>("/v1/staff/me").catch(() => null);
  if (!here?.demo) await request("/v1/demo/session", { method: "POST" });
  const home = window.location.pathname === "/desk/demo" ? "/desk/" : "/";
  const topic = new URLSearchParams(window.location.search).get("topic") ?? "inbox";
  // Each topic says which desk it is on, so one opened earlier does not decide it.
  chooseDesk(topic === "employee" ? "employee" : "customer");
  if (SCREENS.has(topic)) return `${home}?screen=${topic}`;
  if (topic === "request") {
    // Open on a request that shows the most: one with an owner, a note and a reply.
    const { tickets } = await request<{ tickets: InboxTicket[] }>("/v1/agent/tickets?view=all");
    const pick = tickets.find((ticket) => ticket.assignee_id && ticket.latest_message) ?? tickets[0];
    if (pick) return `${home}?ticket=${pick.id}`;
  }
  return home;
}

export function DemoEntry() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    entering ??= enter();
    entering.then(
      (to) => window.location.replace(to),
      () => setFailed(true),
    );
  }, []);

  return (
    <div className="grid h-full place-items-center bg-white px-6 text-center text-sm text-muted">
      {failed ? (
        <div>
          <p className="text-base font-medium text-ink">The demo is not available just now.</p>
          <p className="mt-2">
            You can still{" "}
            <a href="/signup" className="font-medium text-ink underline underline-offset-2">
              start a free workspace
            </a>{" "}
            and see it with your own data.
          </p>
        </div>
      ) : (
        "Opening the demo…"
      )}
    </div>
  );
}
