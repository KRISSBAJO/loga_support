import { useEffect, useState } from "react";
import { api, type TicketWhatsApp } from "../lib/api.ts";
import { clockTime, timeAgo } from "../lib/time.ts";

// For a request that came by WhatsApp: the customer's number, how long a
// reply can still go as written, and how the latest replies went.

type OnWhatsApp = Extract<TicketWhatsApp, { whatsapp: true }>;

const STATUS: Record<OnWhatsApp["replies"][number]["status"], string> = {
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Not delivered",
};

export function useTicketWhatsApp(ticketId: string, refresh: unknown, involved: boolean) {
  const [state, setState] = useState<OnWhatsApp | null>(null);
  useEffect(() => {
    if (!involved) {
      setState(null);
      return;
    }
    let live = true;
    api.ticketWhatsApp(ticketId).then((answer) => live && setState(answer.whatsapp ? answer : null), () => undefined);
    return () => {
      live = false;
    };
  }, [ticketId, refresh, involved]);
  return state;
}

export function WhatsAppPanel({ state }: { state: OnWhatsApp }) {
  const latest = state.replies[0];
  return (
    <div className="space-y-2 text-[13px] leading-relaxed">
      <p>
        <a href={`https://wa.me/${state.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer" className="font-medium text-ink underline underline-offset-2">
          {state.phone}
        </a>
      </p>
      {!state.connected ? (
        <p className="text-note-ink">WhatsApp is disconnected. Replies are emailed if the customer has an address.</p>
      ) : state.window_open && state.window_ends_at ? (
        <p className="text-muted">Replies go as written until {clockTime(state.window_ends_at)}, 24 hours after the customer last wrote.</p>
      ) : state.template_set ? (
        <p className="text-muted">More than 24 hours since the customer wrote: replies go as your approved template until they write again.</p>
      ) : (
        <p className="text-note-ink">More than 24 hours since the customer wrote, and no template is set, so WhatsApp won't take a reply until they write again.</p>
      )}
      {latest && (
        <p className={latest.status === "failed" ? "text-note-ink" : "text-muted"}>
          Latest reply: <span className="font-medium">{STATUS[latest.status]}</span>
          {latest.kind === "template" ? " (as the template)" : ""}, {timeAgo(latest.updated_at)}
          {latest.status === "failed" && latest.error ? `. ${latest.error}` : ""}
        </p>
      )}
    </div>
  );
}
