import { Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Voicemail } from "lucide-react";
import { useEffect, useState } from "react";
import { api, type TicketCall } from "../lib/api.ts";
import { timeAgo } from "../lib/time.ts";
import { toast } from "../lib/toast.tsx";
import { pillButton } from "../lib/ui.tsx";

// A request's phone calls: who answered, how long, voicemails to play, and
// calling the customer back (their phone rings after yours).

const minutes = (seconds: number | null) => (seconds === null ? "" : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);

function describe(call: TicketCall): string {
  if (call.direction === "out") {
    return call.status === "answered"
      ? `${call.who ?? "Someone"} called them back (${minutes(call.duration_seconds)})`
      : call.status === "ringing"
        ? `${call.who ?? "Someone"} is calling them back`
        : call.status === "failed"
          ? `${call.who ?? "Someone"} tried to call back; their own phone wasn't answered`
          : `${call.who ?? "Someone"} called back; no answer`;
  }
  return call.status === "answered"
    ? `Answered by ${call.who ?? "the team"} (${minutes(call.duration_seconds)})`
    : call.status === "voicemail"
      ? `Missed call, voicemail (${minutes(call.recording_seconds)})`
      : call.status === "ringing"
        ? "Calling now"
        : "Missed call, no message";
}

export function useTicketCalls(ticketId: string, refresh: unknown, show: boolean) {
  const [state, setState] = useState<{ calls: TicketCall[]; can_call: boolean; why_not: string | null } | null>(null);
  useEffect(() => {
    if (!show) return setState(null);
    let live = true;
    api.ticketCalls(ticketId).then((answer) => live && setState(answer), () => undefined);
    return () => {
      live = false;
    };
  }, [ticketId, refresh, show]);
  return state;
}

export function CallsPanel(props: { ticketId: string; state: { calls: TicketCall[]; can_call: boolean; why_not: string | null }; canWork: boolean }) {
  const [calling, setCalling] = useState(false);
  async function call() {
    setCalling(true);
    try {
      const started = await api.callCustomer(props.ticketId);
      toast.success(`Your phone (${started.ringing}) is ringing. Answer it and you'll be connected to the customer.`);
    } catch (caught) {
      toast.error(caught instanceof Error ? caught.message : "The call could not be started.");
    } finally {
      setCalling(false);
    }
  }
  return (
    <div className="space-y-3 text-[13px] leading-relaxed">
      {props.state.calls.length === 0 && <p className="text-muted">No calls yet.</p>}
      {props.state.calls.length > 0 && (
        <ul className="space-y-2.5">
          {props.state.calls.map((entry) => {
            const Icon = entry.direction === "out" ? PhoneOutgoing : entry.status === "voicemail" ? Voicemail : entry.status === "missed" ? PhoneMissed : PhoneIncoming;
            return (
              <li key={entry.id}>
                <p className="flex items-start gap-2">
                  <Icon size={13} className={`mt-0.5 shrink-0 ${entry.status === "missed" || entry.status === "failed" ? "text-note-ink" : "text-muted"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1">{describe(entry)}</span>
                  <span className="shrink-0 text-xs text-muted">{timeAgo(entry.created_at)}</span>
                </p>
                {entry.has_recording && <audio controls preload="none" src={`/v1/agent/calls/${entry.id}/recording`} className="mt-1.5 h-9 w-full" aria-label="Voicemail" />}
              </li>
            );
          })}
        </ul>
      )}
      {props.canWork &&
        (props.state.can_call ? (
          <button type="button" className={`${pillButton} h-8 px-3 text-[12.5px]`} disabled={calling} onClick={() => void call()}>
            <Phone size={13} aria-hidden="true" />
            {calling ? "Ringing your phone…" : "Call the customer"}
          </button>
        ) : (
          props.state.why_not && <p className="text-xs text-muted">{props.state.why_not}</p>
        ))}
    </div>
  );
}
