import { isUuid, listen, type Listener } from "@logaxp/db";

// Live push for the agent desk.
//
// "changed" tells a workspace's connected agents that new ticket events exist.
// It carries no data: the client then reads the events through the normal,
// workspace-scoped cursor endpoint. The signal comes from PostgreSQL NOTIFY,
// so it reaches every API process.
//
// Presence (who is viewing or replying) is kept in this process's memory. That
// is correct for one API process; with several, each would only know its own
// agents. Move it to shared storage before scaling out.

export type PresenceState = "viewing" | "typing";

export interface Viewer {
  membership_id: string;
  display_name: string;
  state: PresenceState;
}

export type StreamEvent =
  | { type: "changed" }
  // Something new is in this person's Activity. Sent to them alone.
  | { type: "activity" }
  // Something was posted in a channel, or an alert changed. No ids: each desk then reads what it may see.
  | { type: "channels" }
  | { type: "alerts" }
  | { type: "presence"; ticket_id: string; viewers: Viewer[] };

type Subscriber = (event: StreamEvent) => void;

/** Who is listening: presence on a request is only pushed to those who may know of it. */
interface Listening {
  send: Subscriber;
  desk: string;
  membershipId: string;
}

const PRESENCE_TTL_MS = 30_000;

export class StreamHub {
  private readonly subscribers = new Map<string, Set<Listening>>();
  /** workspace -> ticket -> member -> entry */
  private readonly presence = new Map<string, Map<string, Map<string, Viewer & { expiresAt: number }>>>();
  /** The desk of each request someone has been present on. */
  private readonly desks = new Map<string, string>();
  private listener: Listener | null = null;
  private signals: Listener | null = null;
  private sweeper: NodeJS.Timeout | null = null;

  /** Starts listening for database notifications. Without this, only presence is pushed. */
  async start(connectionString: string): Promise<void> {
    this.listener = await listen(connectionString, "ticket_events", (workspaceId) => {
      if (isUuid(workspaceId)) this.publish(workspaceId, { type: "changed" });
    });
    // "<workspace>:activity:<member>", "<workspace>:channels", "<workspace>:alerts". See migration 0047.
    this.signals = await listen(connectionString, "desk_signals", (payload) => {
      const [workspaceId, kind, memberId] = payload.split(":");
      if (!workspaceId || !isUuid(workspaceId)) return;
      if (kind === "activity" && memberId) {
        for (const subscriber of this.subscribers.get(workspaceId) ?? []) if (subscriber.membershipId === memberId) subscriber.send({ type: "activity" });
      } else if (kind === "channels" || kind === "alerts") {
        this.publish(workspaceId, { type: kind });
      }
    });
    this.sweeper = setInterval(() => this.sweep(), 10_000);
    this.sweeper.unref();
  }

  async stop(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    await this.listener?.stop();
    await this.signals?.stop();
    this.subscribers.clear();
  }

  /** Every event is delivered only to subscribers of the same workspace. */
  subscribe(workspaceId: string, subscriber: Subscriber, who = { desk: "customer", membershipId: "" }): () => void {
    let set = this.subscribers.get(workspaceId);
    if (!set) this.subscribers.set(workspaceId, (set = new Set()));
    const listening: Listening = { send: subscriber, ...who };
    set.add(listening);
    return () => {
      set.delete(listening);
      if (set.size === 0) this.subscribers.delete(workspaceId);
    };
  }

  /** "changed" carries nothing and goes to everyone: each then reads only what they may see. */
  publish(workspaceId: string, event: StreamEvent): void {
    for (const subscriber of this.subscribers.get(workspaceId) ?? []) subscriber.send(event);
  }

  /**
   * Presence names a request and who is in it. On the customer desk that goes
   * to the desk; on the employee desk, where not everyone may see every
   * request, only to the people who are in that request themselves.
   */
  private publishPresence(workspaceId: string, ticketId: string, viewers: Viewer[]): void {
    const desk = this.desks.get(ticketId) ?? "customer";
    const present = new Set(this.presence.get(workspaceId)?.get(ticketId)?.keys() ?? []);
    for (const subscriber of this.subscribers.get(workspaceId) ?? []) {
      if (subscriber.desk !== desk) continue;
      if (desk !== "customer" && !present.has(subscriber.membershipId)) continue;
      subscriber.send({ type: "presence", ticket_id: ticketId, viewers });
    }
  }

  viewers(workspaceId: string, ticketId: string): Viewer[] {
    const entries = this.presence.get(workspaceId)?.get(ticketId);
    if (!entries) return [];
    const now = Date.now();
    return [...entries.values()]
      .filter((entry) => entry.expiresAt > now)
      .map(({ membership_id, display_name, state }) => ({ membership_id, display_name, state }));
  }

  /** The caller must already have checked that the ticket belongs to the workspace. */
  setPresence(
    workspaceId: string,
    ticketId: string,
    member: { membershipId: string; displayName: string },
    state: PresenceState | "left",
    desk = "customer",
  ): Viewer[] {
    this.desks.set(ticketId, desk);
    let tickets = this.presence.get(workspaceId);
    if (!tickets) this.presence.set(workspaceId, (tickets = new Map()));
    let entries = tickets.get(ticketId);
    if (!entries) tickets.set(ticketId, (entries = new Map()));

    if (state === "left") entries.delete(member.membershipId);
    else {
      entries.set(member.membershipId, {
        membership_id: member.membershipId,
        display_name: member.displayName,
        state,
        expiresAt: Date.now() + PRESENCE_TTL_MS,
      });
    }

    const viewers = this.viewers(workspaceId, ticketId);
    this.publishPresence(workspaceId, ticketId, viewers);
    return viewers;
  }

  /** Drops agents whose heartbeats stopped, and tells the others. */
  private sweep(): void {
    const now = Date.now();
    for (const [workspaceId, tickets] of this.presence) {
      for (const [ticketId, entries] of tickets) {
        let expired = false;
        for (const [membershipId, entry] of entries) {
          if (entry.expiresAt <= now) {
            entries.delete(membershipId);
            expired = true;
          }
        }
        if (expired) {
          this.publishPresence(workspaceId, ticketId, this.viewers(workspaceId, ticketId));
        }
        if (entries.size === 0) tickets.delete(ticketId);
      }
      if (tickets.size === 0) this.presence.delete(workspaceId);
    }
  }
}
