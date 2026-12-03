import {
  callTwilio,
  decryptSecret,
  formatPhone,
  twilioErrorInWords,
  verifyTwilioSignature,
  withWorkspace,
  type Pool,
  type Tx,
} from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { addCustomerReply, replyState, type TicketState } from "./portal.ts";
import { createTicket, recordEvent } from "./tickets.ts";

// Phone calls with customers, on the workspace's Twilio number.
//
// A call to the number plays the greeting and rings whoever is on call now
// on the chosen rotas, all at once, at the numbers they have proved are
// theirs. The person who answers first hears who is calling. If nobody
// answers, the caller may leave a voicemail. What happened is written on the
// caller's request (their open one, or a new one) as a message from them, so
// it counts like any other contact; a voicemail can be played from the desk.
//
// Someone on the team can call a customer back from a request: Twilio rings
// their own phone, then connects them to the customer, showing the
// workspace's number. That call is written as a team-only note.
//
// Twilio signs every request with the account's auth token; each answer to
// Twilio is TwiML.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export interface VoiceOptions {
  secretsKey: string;
  fetch: typeof fetch;
  twilioBase: string;
  publicApiUrl: string;
}

interface Connection {
  account_sid: string;
  auth_token_ciphertext: string;
  phone_number: string;
  phone_sid: string | null;
  application_id: string;
  voice_enabled: boolean;
  voice_greeting: string | null;
  voice_schedule_ids: string[];
  voicemail_enabled: boolean;
}

const CONNECTION_SQL =
  "SELECT account_sid, auth_token_ciphertext, phone_number, phone_sid, application_id, voice_enabled, voice_greeting, voice_schedule_ids, voicemail_enabled FROM sms_connections";

const voiceUrl = (options: Pick<VoiceOptions, "publicApiUrl">, workspaceId: string, path: string) => `${options.publicApiUrl}/v1/voice/${workspaceId}/${path}`;

const xml = (value: string) => value.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);
export const twiml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
const say = (text: string) => `<Say>${xml(text)}</Say>`;

const minutes = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export async function voiceSettings(tx: Tx) {
  const row = (await tx.query<Connection>(CONNECTION_SQL)).rows[0];
  const schedules = await tx.query<{ id: string; name: string }>("SELECT id, name FROM oncall_schedules ORDER BY lower(name)");
  if (!row) return { available: false as const, schedules: schedules.rows };
  return {
    available: true as const,
    enabled: row.voice_enabled,
    greeting: row.voice_greeting,
    schedule_ids: row.voice_schedule_ids,
    voicemail: row.voicemail_enabled,
    schedules: schedules.rows,
  };
}

/** Switches calls on or off and changes their setup. Switching on points the number's calls here, through Twilio. */
export async function saveVoiceSettings(
  tx: Tx,
  actor: Actor,
  options: VoiceOptions,
  input: { enabled?: boolean | undefined; greeting?: string | null | undefined; schedule_ids?: string[] | undefined; voicemail?: boolean | undefined },
) {
  const row = (await tx.query<Connection>(CONNECTION_SQL)).rows[0];
  if (!row) throw new DomainError(422, "sms_not_connected", "Connect the Twilio number first, under SMS.");
  if (input.schedule_ids?.length) {
    const found = await tx.query("SELECT 1 FROM oncall_schedules WHERE id = ANY($1::uuid[])", [input.schedule_ids]);
    if (found.rowCount !== new Set(input.schedule_ids).size) throw new DomainError(422, "unknown_rota", "One of those rotas does not exist.");
  }
  const enabled = input.enabled ?? row.voice_enabled;
  const schedules = input.schedule_ids ?? row.voice_schedule_ids;
  if (enabled && schedules.length === 0 && !(input.voicemail ?? row.voicemail_enabled)) {
    throw new DomainError(422, "nobody_to_ring", "Choose a rota to ring, or turn on voicemail, so a call goes somewhere.");
  }

  // Calls to the number come here, or stop coming here.
  if (enabled !== row.voice_enabled && row.phone_sid) {
    const token = decryptSecret(row.auth_token_ciphertext, options.secretsKey);
    let answer;
    try {
      answer = await callTwilio(options.fetch, options.twilioBase, row.account_sid, token, `/IncomingPhoneNumbers/${encodeURIComponent(row.phone_sid)}.json`, enabled
        ? { VoiceUrl: voiceUrl(options, actor.workspaceId, "incoming"), VoiceMethod: "POST", StatusCallback: voiceUrl(options, actor.workspaceId, "status"), StatusCallbackMethod: "POST" }
        : { VoiceUrl: "", StatusCallback: "" });
    } catch {
      throw new DomainError(502, "twilio_unreachable", "Twilio could not be reached. Try again in a moment.");
    }
    if (!answer.ok) throw new DomainError(422, "twilio_refused", twilioErrorInWords(answer));
  }

  await tx.query(
    `UPDATE sms_connections SET voice_enabled = $1, voice_greeting = $2, voice_schedule_ids = $3, voicemail_enabled = $4`,
    [enabled, input.greeting === undefined ? row.voice_greeting : input.greeting?.trim() || null, schedules, input.voicemail ?? row.voicemail_enabled],
  );
  await tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'workspace', $1, $4)", [
    actor.workspaceId, actor.membershipId, enabled === row.voice_enabled ? "voice.updated" : enabled ? "voice.enabled" : "voice.disabled", JSON.stringify({ rotas: schedules.length }),
  ]);
  return voiceSettings(tx);
}

// ---------------------------------------------------------------------------
// Twilio calls us
// ---------------------------------------------------------------------------

/** Checks Twilio's signature over the address it called. Null when it is not Twilio for this workspace. */
export async function voiceCaller(pool: Pool, secretsKey: string, workspaceId: string, url: string, params: Record<string, string>, signature: string | undefined): Promise<Connection | null> {
  const row = (await withWorkspace(pool, workspaceId, (tx) => tx.query<Connection>(CONNECTION_SQL), { unscoped: true })).rows[0];
  if (!row) return null;
  return verifyTwilioSignature(decryptSecret(row.auth_token_ciphertext, secretsKey), url, params, signature) ? row : null;
}

/** Who to ring now: the person on call on each chosen rota, at a number they have proved. */
async function peopleOnCall(tx: Tx, scheduleIds: string[]) {
  if (scheduleIds.length === 0) return [];
  const { rows } = await tx.query<{ id: string; display_name: string; phone: string }>(
    `SELECT DISTINCT m.id, m.display_name, m.phone
       FROM unnest($1::uuid[]) AS s(id)
       JOIN staff_memberships m ON m.id = oncall_at(s.id)
      WHERE m.phone IS NOT NULL AND m.phone_verified_at IS NOT NULL AND m.deactivated_at IS NULL`,
    [scheduleIds],
  );
  return rows;
}

/** A customer calls. Answers with the greeting and the people to ring, or straight to voicemail. */
export async function incomingCall(pool: Pool, options: VoiceOptions, workspaceId: string, connection: Connection, params: Record<string, string>): Promise<string> {
  const from = (params.From ?? "").replace(/^\+/, "");
  const callSid = params.CallSid ?? "";
  if (!connection.voice_enabled || !/^CA[0-9a-f]{32}$/.test(callSid)) return twiml(`${say("Sorry, this number does not take calls.")}<Hangup/>`);
  // A withheld number can still be helped; it is written as an unknown caller.
  const phone = /^[0-9]{6,15}$/.test(from) ? from : null;

  const { callId, people } = await withWorkspace(pool, workspaceId, async (tx) => {
    let contact = phone ? (await tx.query<{ id: string; display_name: string | null }>("SELECT id, display_name FROM contacts WHERE phone = $1 AND erased_at IS NULL", [phone])).rows[0] : undefined;
    if (!contact) {
      contact = (await tx.query<{ id: string; display_name: string | null }>(
        "INSERT INTO contacts (workspace_id, display_name, phone) VALUES ($1, $2, $3) RETURNING id, display_name",
        [workspaceId, phone ? null : "Unknown caller", phone],
      )).rows[0]!;
    }
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO phone_calls (workspace_id, call_sid, direction, contact_id) VALUES ($1, $2, 'in', $3)
       ON CONFLICT (workspace_id, call_sid) DO UPDATE SET call_sid = EXCLUDED.call_sid RETURNING id`,
      [workspaceId, callSid, contact.id],
    );
    return { callId: inserted.rows[0]!.id, people: await peopleOnCall(tx, connection.voice_schedule_ids) };
  }, { unscoped: true });

  const greeting = connection.voice_greeting ? say(connection.voice_greeting) : "";
  if (people.length === 0) return twiml(greeting + voicemailTwiml(options, workspaceId, connection, callId));
  const numbers = people
    .map((person) => `<Number url="${xml(`${voiceUrl(options, workspaceId, "whisper")}?call=${callId}&member=${person.id}`)}">${xml(person.phone)}</Number>`)
    .join("");
  return twiml(`${greeting}<Dial timeout="25" answerOnBridge="true" action="${xml(`${voiceUrl(options, workspaceId, "dialed")}?call=${callId}`)}">${numbers}</Dial>`);
}

function voicemailTwiml(options: VoiceOptions, workspaceId: string, connection: Connection, callId: string) {
  if (!connection.voicemail_enabled) return `${say("Sorry, no one can take your call right now. Please try again later.")}<Hangup/>`;
  return `${say("Sorry, no one can take your call right now. Please leave a message after the tone, then hang up.")}<Record maxLength="180" playBeep="true" action="${xml(`${voiceUrl(options, workspaceId, "voicemail")}?call=${callId}`)}"/>`;
}

/** The person who answered hears who is calling before they are connected. */
export async function whisper(pool: Pool, workspaceId: string, callId: string, membershipId: string): Promise<string> {
  const name = await withWorkspace(pool, workspaceId, async (tx) => {
    await tx.query("UPDATE phone_calls SET membership_id = $2, answered_at = COALESCE(answered_at, now()) WHERE id = $1 AND direction = 'in'", [callId, membershipId]);
    const row = (await tx.query<{ display_name: string | null; phone: string | null }>(
      "SELECT c.display_name, c.phone FROM phone_calls p JOIN contacts c ON c.id = p.contact_id WHERE p.id = $1",
      [callId],
    )).rows[0];
    return row?.display_name ?? (row?.phone ? formatPhone(row.phone).split("").join(" ") : "an unknown number");
  }, { unscoped: true });
  return twiml(say(`Customer call from ${name}. Connecting.`));
}

/** The ringing is over: someone answered and they have spoken, or nobody did. */
export async function dialed(pool: Pool, options: VoiceOptions, workspaceId: string, connection: Connection, callId: string, params: Record<string, string>): Promise<string> {
  const status = params.DialCallStatus;
  if (status === "completed" || status === "answered") {
    await finish(pool, workspaceId, callId, { status: "answered", duration: Number(params.DialCallDuration) || 0 });
    return twiml("<Hangup/>");
  }
  return twiml(voicemailTwiml(options, workspaceId, connection, callId));
}

/** The voicemail is recorded (or the caller hung up without one). */
export async function voicemail(pool: Pool, workspaceId: string, callId: string, params: Record<string, string>): Promise<string> {
  const seconds = Number(params.RecordingDuration) || 0;
  const recording = /^RE[0-9a-f]{32}$/.test(params.RecordingSid ?? "") ? params.RecordingSid! : null;
  await finish(pool, workspaceId, callId, recording && seconds > 0 ? { status: "voicemail", duration: seconds, recording } : { status: "missed", duration: 0 });
  return twiml(`${say("Thank you. We will get back to you. Goodbye.")}<Hangup/>`);
}

/** Twilio says a call has ended. Anything not yet written, such as a caller who hung up while it rang, is written now. */
export async function callEnded(pool: Pool, workspaceId: string, params: Record<string, string>): Promise<void> {
  const call = (await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ id: string; status: string; direction: string }>("SELECT id, status, direction FROM phone_calls WHERE call_sid = $1", [params.CallSid ?? ""]), { unscoped: true })).rows[0];
  if (!call || call.status !== "ringing") return;
  // Calling back: their own phone was never answered.
  await finish(pool, workspaceId, call.id, { status: call.direction === "out" ? "failed" : "missed", duration: 0 });
}

/** Writes what happened on the request, once. */
async function finish(pool: Pool, workspaceId: string, callId: string, outcome: { status: "answered" | "voicemail" | "missed" | "failed"; duration: number; recording?: string }): Promise<void> {
  await withWorkspace(pool, workspaceId, async (tx) => {
    const call = (await tx.query<{ id: string; direction: string; contact_id: string; ticket_id: string | null; message_id: string | null; membership_id: string | null; phone: string | null; name: string | null }>(
      `SELECT p.id, p.direction, p.contact_id, p.ticket_id, p.message_id, p.membership_id, c.phone, c.display_name AS name
         FROM phone_calls p JOIN contacts c ON c.id = p.contact_id WHERE p.id = $1 FOR UPDATE OF p`,
      [callId],
    )).rows[0];
    if (!call || call.message_id) return;
    const who = call.membership_id
      ? (await tx.query<{ display_name: string }>("SELECT display_name FROM staff_memberships WHERE id = $1", [call.membership_id])).rows[0]?.display_name ?? "someone on the team"
      : "someone on the team";

    let messageId: string;
    let ticketId = call.ticket_id;
    if (call.direction === "out") {
      // A call back is the team's own work: a note on the request.
      const customer = call.name ?? (call.phone ? formatPhone(call.phone) : "the customer");
      const body = outcome.status === "answered"
        ? `${who} called ${customer} back and spoke for ${minutes(outcome.duration)}.`
        : outcome.status === "failed"
          ? `${who} tried to call ${customer} back, but their own phone wasn't answered.`
          : `${who} called ${customer} back. Nobody answered.`;
      messageId = (await tx.query<{ id: string }>(
        `INSERT INTO messages (workspace_id, ticket_id, author_type, author_membership_id, channel, visibility, body)
         VALUES ($1, $2, 'staff', $3, 'phone', 'internal', $4) RETURNING id`,
        [workspaceId, ticketId, call.membership_id, body],
      )).rows[0]!.id;
      await tx.query("UPDATE tickets SET version = version + 1, updated_at = now() WHERE id = $1", [ticketId]);
      await recordEvent(tx, workspaceId, ticketId!, "message.created", { type: "staff", id: call.membership_id }, { message_id: messageId, visibility: "internal", channel: "phone" });
    } else {
      const body = outcome.status === "answered"
        ? `Phone call, answered by ${who} (${minutes(outcome.duration)}).`
        : outcome.status === "voicemail"
          ? `Missed call. Left a voicemail (${minutes(outcome.duration)}).`
          : "Missed call. Nobody answered and no message was left.";
      // Their open request, whatever it came by, or a new one.
      const open = (await tx.query<TicketState & { id: string }>(
        `SELECT t.id, t.status, t.waiting_on, t.first_response_at, t.reopen_until FROM tickets t
          WHERE t.contact_id = $1 AND t.desk = 'customer' ORDER BY t.updated_at DESC LIMIT 1 FOR UPDATE OF t`,
        [call.contact_id],
      )).rows[0];
      if (open && replyState(open).can_reply) {
        ticketId = open.id;
        messageId = (await addCustomerReply(tx, { workspaceId, ticket: open, contactId: call.contact_id, body, channel: "phone" })).id;
      } else {
        const application = (await tx.query<{ application_id: string }>("SELECT application_id FROM sms_connections")).rows[0]!.application_id;
        const environment = (await tx.query<{ id: string }>("SELECT id FROM environments WHERE application_id = $1 ORDER BY (name = 'production') DESC LIMIT 1", [application])).rows[0]!;
        const created = await createTicket(tx, {
          workspaceId,
          applicationId: application,
          environmentId: environment.id,
          customer: { contactId: call.contact_id },
          subject: `${outcome.status === "answered" ? "Phone call" : "Missed call"} from ${call.name ?? (call.phone ? formatPhone(call.phone) : "an unknown number")}`,
          body,
          contextSource: "server_api",
          channel: "phone",
          actor: { type: "contact", id: call.contact_id },
        });
        ticketId = created.id;
        messageId = (await tx.query<{ id: string }>("SELECT id FROM messages WHERE ticket_id = $1 ORDER BY created_at LIMIT 1", [ticketId])).rows[0]!.id;
      }
    }
    await tx.query(
      `UPDATE phone_calls SET status = $2, ticket_id = $3, message_id = $4, ended_at = now(), duration_seconds = $5,
              recording_sid = $6, recording_seconds = $7 WHERE id = $1`,
      [callId, outcome.status, ticketId, messageId, outcome.duration, outcome.recording ?? null, outcome.recording ? outcome.duration : null],
    );
  }, { unscoped: true });
}

// ---------------------------------------------------------------------------
// The desk
// ---------------------------------------------------------------------------

/** A request's calls, and whether this member of staff can call the customer back. */
export async function ticketCalls(tx: Tx, ticketId: string, membershipId: string) {
  const ticket = (await tx.query<{ phone: string | null; desk: string }>(
    "SELECT c.phone, t.desk FROM tickets t JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id WHERE t.id = $1",
    [ticketId],
  )).rows[0];
  if (!ticket) throw notFound("Request");
  const calls = await tx.query<{ id: string; direction: string; status: string; who: string | null; duration_seconds: number | null; recording_seconds: number | null; has_recording: boolean; created_at: Date }>(
    `SELECT p.id, p.direction, p.status, m.display_name AS who, p.duration_seconds, p.recording_seconds, (p.recording_sid IS NOT NULL) AS has_recording, p.created_at
       FROM phone_calls p LEFT JOIN staff_memberships m ON m.id = p.membership_id
      WHERE p.ticket_id = $1 ORDER BY p.created_at DESC LIMIT 30`,
    [ticketId],
  );
  const connection = (await tx.query<{ voice_enabled: boolean }>("SELECT voice_enabled FROM sms_connections")).rows[0];
  const me = (await tx.query<{ phone: string | null; verified: boolean }>("SELECT phone, (phone_verified_at IS NOT NULL) AS verified FROM staff_memberships WHERE id = $1", [membershipId])).rows[0];
  const whyNot = !connection?.voice_enabled
    ? "Phone calls are not switched on (Settings, SMS and calls)."
    : !ticket.phone
      ? "This customer has no phone number. Add one with Link email or WhatsApp."
      : !me?.phone || !me.verified
        ? "Add and confirm your own phone number under your notification settings, so the call can ring you first."
        : null;
  return {
    calls: calls.rows.map((call) => ({ ...call, created_at: call.created_at.toISOString() })),
    can_call: whyNot === null && ticket.desk === "customer",
    why_not: ticket.desk === "customer" ? whyNot : "Calls are for customer requests.",
  };
}

/** Calls the customer back: rings this member of staff first, then connects them. */
export async function callBack(tx: Tx, actor: Actor, options: VoiceOptions, ticketId: string) {
  const state = await ticketCalls(tx, ticketId, actor.membershipId);
  if (!state.can_call) throw new DomainError(422, "cannot_call", state.why_not ?? "This customer can't be called.");
  const connection = (await tx.query<Connection>(CONNECTION_SQL)).rows[0]!;
  const ticket = (await tx.query<{ contact_id: string }>("SELECT contact_id FROM tickets WHERE id = $1", [ticketId])).rows[0]!;
  const me = (await tx.query<{ phone: string }>("SELECT phone FROM staff_memberships WHERE id = $1", [actor.membershipId])).rows[0]!;
  const callId = (await tx.query<{ id: string }>("SELECT gen_random_uuid() AS id")).rows[0]!.id;

  let answer;
  try {
    answer = await callTwilio(options.fetch, options.twilioBase, connection.account_sid, decryptSecret(connection.auth_token_ciphertext, options.secretsKey), "/Calls.json", {
      To: me.phone,
      From: `+${connection.phone_number}`,
      Url: `${voiceUrl(options, actor.workspaceId, "bridge")}?call=${callId}`,
      StatusCallback: voiceUrl(options, actor.workspaceId, "status"),
    });
  } catch {
    throw new DomainError(502, "twilio_unreachable", "Twilio could not be reached. Try again in a moment.");
  }
  if (!answer.ok || typeof answer.body.sid !== "string") throw new DomainError(422, "twilio_refused", twilioErrorInWords(answer));
  await tx.query(
    "INSERT INTO phone_calls (id, workspace_id, call_sid, direction, contact_id, ticket_id, membership_id) VALUES ($1, $2, $3, 'out', $4, $5, $6)",
    [callId, actor.workspaceId, answer.body.sid, ticket.contact_id, ticketId, actor.membershipId],
  );
  return { call_id: callId, ringing: me.phone };
}

/** Their own phone was answered: connect them to the customer. */
export async function bridge(pool: Pool, options: VoiceOptions, workspaceId: string, connection: Connection, callId: string): Promise<string> {
  const customer = (await withWorkspace(pool, workspaceId, (tx) =>
    tx.query<{ phone: string | null; display_name: string | null }>(
      "SELECT c.phone, c.display_name FROM phone_calls p JOIN contacts c ON c.id = p.contact_id WHERE p.id = $1 AND p.direction = 'out'",
      [callId],
    ), { unscoped: true })).rows[0];
  if (!customer?.phone) return twiml(`${say("Sorry, this customer can't be called.")}<Hangup/>`);
  return twiml(
    `${say(`Calling ${customer.display_name ?? "the customer"}.`)}<Dial callerId="+${connection.phone_number}" timeout="30" action="${xml(`${voiceUrl(options, workspaceId, "bridged")}?call=${callId}`)}"><Number>+${customer.phone}</Number></Dial>`,
  );
}

/** The customer's side of a call back has ended. */
export async function bridged(pool: Pool, workspaceId: string, callId: string, params: Record<string, string>): Promise<string> {
  const status = params.DialCallStatus;
  const spoke = status === "completed" || status === "answered";
  await finish(pool, workspaceId, callId, { status: spoke ? "answered" : "missed", duration: spoke ? Number(params.DialCallDuration) || 0 : 0 });
  return twiml(spoke ? "<Hangup/>" : `${say("The customer didn't answer.")}<Hangup/>`);
}

/** A voicemail's sound, fetched from Twilio for someone who can see the request. */
export async function recording(pool: Pool, options: VoiceOptions, workspaceId: string, callId: string): Promise<Response> {
  const found = await withWorkspace(pool, workspaceId, async (tx) => {
    const call = (await tx.query<{ recording_sid: string | null }>(
      "SELECT p.recording_sid FROM phone_calls p WHERE p.id = $1 AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = p.ticket_id)",
      [callId],
    )).rows[0];
    const connection = (await tx.query<Connection>(CONNECTION_SQL)).rows[0];
    return call?.recording_sid && connection ? { sid: call.recording_sid, connection } : null;
  });
  if (!found) throw notFound("Recording");
  const token = decryptSecret(found.connection.auth_token_ciphertext, options.secretsKey);
  const response = await options.fetch(`${options.twilioBase.replace(/\/+$/, "")}/2010-04-01/Accounts/${found.connection.account_sid}/Recordings/${found.sid}.mp3`, {
    headers: { authorization: `Basic ${Buffer.from(`${found.connection.account_sid}:${token}`).toString("base64")}` },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new DomainError(502, "recording_unavailable", "The recording could not be fetched from Twilio.");
  return response;
}
