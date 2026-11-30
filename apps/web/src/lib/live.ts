import { useEffect, useRef } from "react";

// What the server tells an open desk, as it happens. One connection for the
// whole page, shared by everything that listens, so a screen does not have to
// ask every few seconds whether anything is new.
//
// A signal carries no content: only that something of a kind has changed.
// Whoever hears it then reads what they are allowed to see, the usual way.

/** "changed": requests. "presence": who is looking at one. "activity": mine alone. "channels" and "alerts": the workspace's. */
export type LiveType = "changed" | "presence" | "activity" | "channels" | "alerts";
const TYPES: LiveType[] = ["changed", "presence", "activity", "channels", "alerts"];

type Listener = (data: unknown) => void;
const listeners = new Map<LiveType, Set<Listener>>();
let stream: EventSource | null = null;
let streamDesk: string | null = null;

/** Opens the connection for the desk being worked. Called once the person is signed in; safe to call again. */
export function connectLive(desk: string): void {
  if (stream && streamDesk === desk) return;
  stream?.close();
  streamDesk = desk;
  // The browser reconnects by itself when the connection drops.
  stream = new EventSource(`/v1/agent/stream?desk=${desk}`);
  for (const type of TYPES) {
    stream.addEventListener(type, (event) => {
      let data: unknown = null;
      try {
        data = JSON.parse((event as MessageEvent<string>).data);
      } catch {
        // A signal with nothing in it is still a signal.
      }
      for (const listener of listeners.get(type) ?? []) listener(data);
    });
  }
}

export function disconnectLive(): void {
  stream?.close();
  stream = null;
  streamDesk = null;
}

/** Listens for one kind of signal. Returns how to stop. */
export function onLive(type: LiveType, listener: Listener): () => void {
  let set = listeners.get(type);
  if (!set) listeners.set(type, (set = new Set()));
  set.add(listener);
  return () => void set.delete(listener);
}

/**
 * Runs `refresh` when any of these signals arrives. Several close together
 * are one refresh. Screens keep a slow timer of their own as well, for a
 * connection that has quietly gone.
 */
export function useLive(types: LiveType[], refresh: () => void): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  const key = types.join(",");
  useEffect(() => {
    let timer: number | undefined;
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => latest.current(), 250);
    };
    const stops = (key.split(",") as LiveType[]).map((type) => onLive(type, soon));
    return () => {
      window.clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [key]);
}
