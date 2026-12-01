import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { toast } from "./toast.tsx";

// Starting a call from anywhere in the desk. Whether calls are set up is asked
// once per page load, and the room opens in a new tab.

let available: Promise<boolean> | null = null;

/** Whether this workspace has calls set up. False until known, and when it is not. */
export function useCallsEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    available ??= api.callsAvailable().then((result) => result.enabled, () => false);
    let current = true;
    void available.then((on) => current && setEnabled(on));
    return () => {
      current = false;
    };
  }, []);
  return enabled;
}

/** Forgets the answer, after calls are connected or disconnected. */
export function forgetCallsEnabled(): void {
  available = null;
}

/**
 * Asks Patvero for a room and opens it. The tab is opened at the click, while
 * the browser still counts it as the person's own doing, then sent to the room
 * once it exists: opened later, it would be stopped as a pop-up.
 */
export async function startCallAndJoin(place: { channel_id: string } | { incident_id: string } | { ticket_id: string }, onError: (caught: unknown) => void): Promise<boolean> {
  const tab = window.open("", "_blank");
  try {
    const call = await api.startCall(place);
    if (tab) {
      tab.opener = null;
      tab.location.href = call.join_url;
    } else {
      window.location.assign(call.join_url);
    }
    toast.success("Call started", { detail: call.invited > 1 ? `Patvero emailed an invitation to ${call.invited} people.` : "Patvero emailed you the invitation." });
    return true;
  } catch (caught) {
    tab?.close();
    onError(caught);
    return false;
  }
}
