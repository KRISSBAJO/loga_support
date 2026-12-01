import { withWorkspace, type Pool, type Tx } from "./index.ts";
import { EXPO_PUSH_URL, sendExpoPush, sendWebPush, type PushMessage, type PushOutcome, type VapidKeys } from "./push.ts";
import { sendSms, sendTeams, sendWhatsApp, type TextConfig } from "./text.ts";
import { decryptSecret } from "./webhooks.ts";

// Telling one person about one thing, by every way they have asked to be told.
//
// It starts from a line in their Activity. A notification is written down,
// then each route is considered in turn and the outcome of each is recorded:
// sent, failed, held because they asked for quiet, or skipped because of a
// setting. So "why was I not told?" always has an answer.
//
// Nothing here carries what a customer wrote. A notification says what
// happened and where; the words are read in the desk, by someone signed in.

export interface NotifyPersonPayload {
  workspaceId: string;
  activityId: string;
}

/**
 * How an email should look, for the sender to lay out in the product's one
 * email design: whose it is (a workspace's name and colour), a heading, a few
 * lines, one button and a footnote. The plain text is sent beside it.
 */
export interface EmailLayout {
  brand: { name: string; color?: string | null };
  preview: string;
  heading: string;
  body: string[];
  facts?: { label: string; value: string }[];
  action: { label: string; url: string };
  note: string;
}

export interface SendEmail {
  (email: { to: string; fromName: string; subject: string; text: string; layout?: EmailLayout }): Promise<void>;
}

export interface NotifyOptions {
  webOrigin: string;
  /** Null when browser push is not set up on this server. */
  vapid: VapidKeys | null;
  fetch?: typeof fetch;
  expoUrl?: string;
  expoAccessToken?: string | null;
  sendEmail?: SendEmail | undefined;
  brandName?: string;
  /** SMS and WhatsApp, as set up on this server. Absent: no text is sent. */
  text?: TextConfig | null;
  /** To read a workspace's Teams address. Absent: nothing is posted to Teams. */
  secretsKey?: string | null;
}

interface Item {
  id: string;
  kind: "mention" | "reply" | "assigned" | "escalation" | "reminder";
  membership_id: string;
  read: boolean;
  events: number;
  updated_at: Date;
  note: string | null;
  actor: string | null;
  ticket_id: string | null;
  reference: string | null;
  ticket_desk: string | null;
  ticket_visible: boolean;
  channel_id: string | null;
  channel_name: string | null;
  channel_kind: string | null;
  channel_readable: boolean;
  post_id: string | null;
  message_id: string | null;
  channel_notify: "all" | "mentions" | "none" | null;
  thread_id: string | null;
  alert_id: string | null;
  alert_title: string | null;
  incident_id: string | null;
  incident_title: string | null;
  // The person, and what they have chosen.
  email: string | null;
  workspace_name: string;
  brand_color: string | null;
  push_kinds: string[];
  notify_mentions: boolean;
  urgent_breaks_quiet: boolean;
  dnd: boolean;
  quiet: boolean;
  already: boolean;
  person_name: string;
  phone: string | null;
  phone_verified: boolean;
  text_route: "off" | "sms" | "whatsapp";
  text_kinds: string[];
  // What the workspace insists on.
  mandatory_kinds: string[];
  urgent_always_breaks: boolean;
  text_allowed: boolean;
  teams_webhook: string | null;
}

/** What happened, in one line, with no customer's words in it. */
function titleOf(item: Item): string {
  const who = item.actor ?? "Someone";
  const place = item.channel_name ? `#${item.channel_name}` : (item.reference ?? "a request");
  if (item.kind === "reminder") return `Reminder: ${item.reference ?? item.alert_title ?? item.incident_title ?? (item.channel_name ? `a thread in #${item.channel_name}` : "something you put aside")}${item.note ? ` (${item.note})` : ""}`;
  if (item.alert_id) return item.kind === "escalation" ? `Nobody has acknowledged: ${item.alert_title}` : `${who} gave you an alert: ${item.alert_title}`;
  if (item.incident_id && !item.channel_id && !item.ticket_id) return `${who} made you the lead of an incident: ${item.incident_title}`;
  if (item.channel_kind === "direct") return item.events > 1 ? `${who} sent you ${item.events} messages` : `${who} sent you a message`;
  switch (item.kind) {
    case "mention":
      return `${who} mentioned you ${item.channel_name ? "in" : "on"} ${place}`;
    case "reply":
      return `${who} ${item.events > 1 ? `added ${item.events} replies` : "replied"} ${item.channel_name ? "in" : "on"} ${place}`;
    case "assigned":
      return `${who} gave you ${place}`;
    default:
      return `A reply is due soon on ${place}`;
  }
}

function urlOf(item: Item, webOrigin: string): string {
  if (item.alert_id) return `${webOrigin}/?alert=${item.alert_id}`;
  if (item.incident_id && !item.channel_id && !item.ticket_id) return `${webOrigin}/?incident=${item.incident_id}`;
  if (item.channel_id) return `${webOrigin}/?channel=${item.channel_id}${item.thread_id ? `&thread=${item.thread_id}` : ""}`;
  if (item.ticket_id) return `${webOrigin}/?${item.ticket_desk === "employee" ? "desk=employee&" : ""}ticket=${item.ticket_id}`;
  return `${webOrigin}/?screen=activity`;
}

const record = (tx: Tx, workspaceId: string, notificationId: string, route: string, status: string, reason: string | null, device: string | null = null) =>
  tx.query("INSERT INTO notification_deliveries (workspace_id, notification_id, route, status, reason, device_label) VALUES ($1, $2, $3, $4, $5, $6)", [workspaceId, notificationId, route, status, reason, device]);

/** Sends one message to every device a person has, and records each. A device that will never work again is forgotten. */
export async function pushToDevices(tx: Tx, options: NotifyOptions, workspaceId: string, membershipId: string, notificationId: string, message: PushMessage): Promise<number> {
  const devices = await tx.query<{ id: string; kind: "web" | "expo"; endpoint: string; p256dh: string | null; auth: string | null; label: string | null }>(
    "SELECT id, kind, endpoint, p256dh, auth, label FROM staff_devices WHERE membership_id = $1 ORDER BY created_at",
    [membershipId],
  );
  if (devices.rowCount === 0) {
    await record(tx, workspaceId, notificationId, "push_web", "skipped", "No browser or phone has been set up to receive notifications.");
    return 0;
  }
  const fetchImpl = options.fetch ?? fetch;
  // The badge on the app's icon: what is still unread, this line included.
  if (message.badge === undefined) {
    const unread = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM activity_items WHERE membership_id = $1 AND read_at IS NULL", [membershipId]);
    message = { ...message, badge: unread.rows[0]!.n };
  }
  let sent = 0;
  for (const device of devices.rows) {
    const route = device.kind === "web" ? "push_web" : "push_mobile";
    let outcome: PushOutcome;
    if (device.kind === "web") {
      outcome = options.vapid
        ? await sendWebPush(fetchImpl, options.vapid, { endpoint: device.endpoint, p256dh: device.p256dh!, auth: device.auth! }, message)
        : { ok: false, error: "Browser push is not set up on this server.", gone: false };
    } else {
      outcome = await sendExpoPush(fetchImpl, options.expoUrl ?? EXPO_PUSH_URL, options.expoAccessToken ?? null, device.endpoint, message);
    }
    if (outcome.ok) {
      sent += 1;
      await record(tx, workspaceId, notificationId, route, "sent", null, device.label);
      await tx.query("UPDATE staff_devices SET last_sent_at = now() WHERE id = $1", [device.id]);
    } else {
      await record(tx, workspaceId, notificationId, route, "failed", outcome.error, device.label);
      if (outcome.gone) await tx.query("DELETE FROM staff_devices WHERE id = $1", [device.id]);
    }
  }
  return sent;
}

/**
 * Tells a person about a line in their Activity. Safe to run twice: the
 * second time finds the notification already made. Returns what it did, for
 * the log: "sent", "held", "skipped", or "nothing" when there was nothing to say.
 */
export async function notifyPerson(pool: Pool, options: NotifyOptions, payload: NotifyPersonPayload): Promise<"sent" | "held" | "skipped" | "nothing"> {
  return withWorkspace(pool, payload.workspaceId, async (tx) => {
    const found = await tx.query<Item>(
      `SELECT a.id::text AS id, a.kind, a.membership_id, a.read_at IS NOT NULL AS read, a.events, a.updated_at, a.note,
              actor.display_name AS actor,
              a.ticket_id, t.reference, t.desk AS ticket_desk,
              (t.id IS NOT NULL AND staff_can_see(m.id, t.desk, t.service_id, t.confidential)) AS ticket_visible,
              a.channel_id, channel_label(c.id, a.membership_id) AS channel_name, c.kind AS channel_kind,
              (c.id IS NOT NULL AND (c.visibility = 'workspace' OR cm.membership_id IS NOT NULL)) AS channel_readable,
              cm.notify AS channel_notify, COALESCE(p.parent_id, p.id)::text AS thread_id, a.post_id::text AS post_id, a.message_id,
              a.alert_id, al.title AS alert_title, a.incident_id, i.title AS incident_title,
              staff_email_for_membership(m.id) AS email, w.name AS workspace_name, w.brand_color,
              m.push_kinds, m.notify_mentions, m.urgent_breaks_quiet,
              (m.dnd_until IS NOT NULL AND m.dnd_until > now()) AS dnd,
              (m.quiet_from IS NOT NULL AND CASE WHEN m.quiet_from <= m.quiet_to
                 THEN (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time >= m.quiet_from AND (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time < m.quiet_to
                 ELSE (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time >= m.quiet_from OR (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::time < m.quiet_to END) AS quiet,
              EXISTS (SELECT 1 FROM staff_notifications n WHERE n.activity_id = a.id AND n.created_at >= a.updated_at) AS already,
              m.display_name AS person_name, m.phone, m.phone_verified_at IS NOT NULL AS phone_verified, m.text_route, m.text_kinds,
              COALESCE(np.mandatory_kinds, '{}') AS mandatory_kinds, COALESCE(np.urgent_always_breaks, false) AS urgent_always_breaks,
              COALESCE(np.text_allowed, true) AS text_allowed, np.teams_webhook_ciphertext AS teams_webhook
         FROM activity_items a
         JOIN staff_memberships m ON m.id = a.membership_id AND m.deactivated_at IS NULL
         JOIN workspaces w ON w.id = a.workspace_id
         LEFT JOIN staff_memberships actor ON actor.id = a.actor_id
         LEFT JOIN tickets t ON t.id = a.ticket_id
         LEFT JOIN channels c ON c.id = a.channel_id
         LEFT JOIN channel_members cm ON cm.channel_id = a.channel_id AND cm.membership_id = a.membership_id
         LEFT JOIN channel_posts p ON p.id = a.post_id
         LEFT JOIN alerts al ON al.id = a.alert_id
         LEFT JOIN incidents i ON i.id = a.incident_id
         LEFT JOIN notification_policies np ON np.workspace_id = a.workspace_id
        WHERE a.id = $1 FOR UPDATE OF a`,
      [payload.activityId],
    );
    const item = found.rows[0];
    // Gone, already read on some device, or already told about.
    if (!item || item.read || item.already) return "nothing";
    // Nobody is told about something that is no longer theirs to see.
    if (item.ticket_id && !item.channel_id && !item.ticket_visible) return "nothing";
    if (item.channel_id && !item.channel_readable) return "nothing";

    const urgent = item.kind === "escalation";
    const title = titleOf(item).slice(0, 300);
    const url = urlOf(item, options.webOrigin);
    const made = await tx.query<{ id: string }>(
      `INSERT INTO staff_notifications (workspace_id, membership_id, kind, title, url, urgent, activity_id, ticket_id, channel_id, alert_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text AS id`,
      [payload.workspaceId, item.membership_id, item.kind, title, url, urgent, item.id, item.ticket_id, item.channel_id, item.alert_id],
    );
    const id = made.rows[0]!.id;

    // What the channel's own setting says, for things that happened in a channel.
    const muted = item.channel_id !== null && (item.channel_notify === "none" || (item.channel_notify === "mentions" && item.kind !== "mention"));

    // What the workspace insists on comes before what the person chose.
    const mandatory = item.mandatory_kinds.includes(item.kind);
    const breaksQuiet = urgent && (item.urgent_breaks_quiet || item.urgent_always_breaks);
    const quietNow = (item.dnd || item.quiet) && !breaksQuiet;

    // ---- Push ----
    let outcome: "sent" | "held" | "skipped";
    if (muted) {
      await record(tx, payload.workspaceId, id, "push_web", "skipped", item.channel_notify === "none" ? `You have muted #${item.channel_name}.` : `#${item.channel_name} is set to mentions only.`);
      outcome = "skipped";
    } else if (!item.push_kinds.includes(item.kind) && !mandatory) {
      await record(tx, payload.workspaceId, id, "push_web", "skipped", "You have turned this kind of notification off.");
      outcome = "skipped";
    } else if (quietNow) {
      await record(tx, payload.workspaceId, id, "push_web", "held", item.dnd ? "Do not disturb is on." : "It is within your quiet hours.");
      outcome = "held";
    } else {
      const sent = await pushToDevices(tx, options, payload.workspaceId, item.membership_id, id, {
        title,
        url,
        tag: `activity-${item.id}`,
        urgent,
        // An alert nobody is on yet can be acknowledged from the notification.
        ...(item.alert_id && (item.kind === "escalation" || item.kind === "assigned") ? { alertId: item.alert_id } : {}),
        // A teammate's words can be answered from it: in the thread or conversation, or as a team-only note. Never to a customer.
        ...((item.kind === "mention" || item.kind === "reply") && !item.alert_id && (item.post_id || (item.ticket_id && item.message_id)) ? { replyTo: item.id } : {}),
      });
      outcome = sent > 0 ? "sent" : "skipped";
    }

    // ---- A text message, for the kinds the person asked to be texted about ----
    if (item.text_route !== "off" && (item.text_kinds.includes(item.kind) || (mandatory && urgent))) {
      const route = item.text_route;
      if (!item.text_allowed) await record(tx, payload.workspaceId, id, route, "skipped", "Your workspace has turned text messages off.");
      else if (!item.phone || !item.phone_verified) await record(tx, payload.workspaceId, id, route, "skipped", "Your phone number has not been confirmed.");
      else if (muted) await record(tx, payload.workspaceId, id, route, "skipped", `#${item.channel_name} is muted or set to mentions only.`);
      else if (quietNow) await record(tx, payload.workspaceId, id, route, "held", item.dnd ? "Do not disturb is on." : "It is within your quiet hours.");
      else if (!options.text) await record(tx, payload.workspaceId, id, route, "skipped", "Text messages are not set up on this server.");
      else {
        const sent =
          route === "sms"
            ? await sendSms(options.fetch ?? fetch, options.text, item.phone, `${options.brandName ?? "LogaRelay"}: ${title}. ${url}`)
            : await sendWhatsApp(options.fetch ?? fetch, options.text, item.phone, title, url);
        await record(tx, payload.workspaceId, id, route, sent.ok ? "sent" : "failed", sent.ok ? null : sent.error, sent.provider);
        if (sent.ok) outcome = "sent";
      }
    }

    // ---- Microsoft Teams hears every page about an alert ----
    if (urgent && item.alert_id && item.teams_webhook && options.secretsKey) {
      let posted: { ok: boolean; error?: string };
      try {
        posted = await sendTeams(options.fetch ?? fetch, decryptSecret(item.teams_webhook, options.secretsKey), `Paging ${item.person_name}: ${item.alert_title}`, url, "Nobody has acknowledged this alert yet.");
      } catch {
        posted = { ok: false, error: "The Teams address could not be read. Save it again." };
      }
      await record(tx, payload.workspaceId, id, "teams", posted.ok ? "sent" : "failed", posted.ok ? null : (posted.error ?? null));
      await tx.query("UPDATE notification_policies SET teams_ok_at = CASE WHEN $2 THEN now() ELSE teams_ok_at END, teams_error = $3 WHERE workspace_id = $1", [payload.workspaceId, posted.ok, posted.ok ? null : (posted.error ?? null)]);
    }

    // ---- Email, for a mention in a channel. (Mentions on a request, and the other emails, have their own job.) ----
    // Once for each unread line: the next message in the same conversation updates the line, and the push, not the inbox.
    if (item.kind === "mention" && item.channel_id && !item.ticket_id && item.events === 1 && options.sendEmail) {
      if (!item.notify_mentions) await record(tx, payload.workspaceId, id, "email", "skipped", "You have turned off email for mentions.");
      else if (item.channel_notify === "none") await record(tx, payload.workspaceId, id, "email", "skipped", `You have muted #${item.channel_name}.`);
      else if (!item.email) await record(tx, payload.workspaceId, id, "email", "skipped", "No email address is on file.");
      else {
        try {
          const direct = item.channel_kind === "direct";
          await options.sendEmail({
            to: item.email,
            fromName: `${item.workspace_name} on ${options.brandName ?? "LogaRelay"}`,
            subject: `${title}`,
            text: [`${title}.`, "", `Open it: ${url}`, "", "The message itself is in the desk, not in this email.", "You can change which emails you get under Preferences in the agent desk."].join("\n"),
            layout: {
              brand: { name: item.workspace_name, color: item.brand_color },
              preview: direct ? "Open the conversation to read and reply." : "Open the conversation to see what was said.",
              heading: title,
              body: [direct ? "It's waiting for you in the desk." : `It's in ${item.channel_name ? `#${item.channel_name}` : "a channel"}, waiting for you in the desk.`, "What was written stays in the desk: it never travels in an email."],
              action: { label: "Open the conversation", url },
              note: direct ? "You get one email for each conversation with something unread. Mute it, or change your emails under Preferences." : "You get this when someone mentions you. Mute the channel, or change your emails under Preferences.",
            },
          });
          await record(tx, payload.workspaceId, id, "email", "sent", null);
        } catch (error) {
          await record(tx, payload.workspaceId, id, "email", "failed", (error as Error).message.slice(0, 250));
        }
      }
    }
    return outcome;
  });
}

/** A message a person sends to their own devices, to see that they arrive. Always sent, whatever quiet they have asked for. */
export async function sendTestNotification(pool: Pool, options: NotifyOptions, workspaceId: string, membershipId: string): Promise<{ id: string; sent: number }> {
  return withWorkspace(pool, workspaceId, async (tx) => {
    const title = "This is a test. If you can read it, notifications reach this device.";
    const made = await tx.query<{ id: string }>(
      "INSERT INTO staff_notifications (workspace_id, membership_id, kind, title, url) VALUES ($1, $2, 'test', $3, $4) RETURNING id::text AS id",
      [workspaceId, membershipId, title, `${options.webOrigin}/?screen=activity`],
    );
    const sent = await pushToDevices(tx, options, workspaceId, membershipId, made.rows[0]!.id, { title, url: `${options.webOrigin}/?screen=activity`, tag: "test" });
    return { id: made.rows[0]!.id, sent };
  });
}

/**
 * The digest: what is still unread, by email, at eight in the morning by the
 * workspace's clock, every day or on Mondays. Counts and a link, no content.
 * Nobody gets an empty one. Returns how many were sent.
 */
export async function sendDigests(pool: Pool, options: NotifyOptions): Promise<number> {
  if (!options.sendEmail) return 0;
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspaces_with_digests() AS id");
  let sent = 0;
  for (const { id: workspaceId } of workspaces.rows) {
    sent += await withWorkspace(pool, workspaceId, async (tx) => {
      const due = await tx.query<{ id: string; email: string | null; workspace_name: string; brand_color: string | null; digest: string; mentions: number; replies: number; assigned: number; escalations: number; reminders: number }>(
        `SELECT m.id, staff_email_for_membership(m.id) AS email, w.name AS workspace_name, w.brand_color, m.digest,
                count(*) FILTER (WHERE a.kind = 'mention')::int AS mentions, count(*) FILTER (WHERE a.kind = 'reply')::int AS replies,
                count(*) FILTER (WHERE a.kind = 'assigned')::int AS assigned, count(*) FILTER (WHERE a.kind = 'escalation')::int AS escalations,
                count(*) FILTER (WHERE a.kind = 'reminder')::int AS reminders
           FROM staff_memberships m
           JOIN workspaces w ON w.id = m.workspace_id
           JOIN activity_items a ON a.membership_id = m.id AND a.read_at IS NULL
          WHERE m.deactivated_at IS NULL AND m.digest <> 'off'
            AND extract(hour FROM now() AT TIME ZONE COALESCE(m.timezone, w.timezone)) >= 8
            AND (m.digest = 'daily' OR extract(isodow FROM now() AT TIME ZONE COALESCE(m.timezone, w.timezone)) = 1)
            AND m.digest_sent_on IS DISTINCT FROM (now() AT TIME ZONE COALESCE(m.timezone, w.timezone))::date
          GROUP BY m.id, w.name, w.brand_color`,
      );
      let here = 0;
      for (const person of due.rows) {
        const lines = [
          [person.mentions, "mention", "mentions"],
          [person.replies, "conversation with new replies", "conversations with new replies"],
          [person.assigned, "thing handed to you", "things handed to you"],
          [person.escalations, "escalation", "escalations"],
          [person.reminders, "reminder", "reminders"],
        ]
          .filter(([count]) => (count as number) > 0)
          .map(([count, one, many]) => `  ${count} ${count === 1 ? one : many}`);
        const total = person.mentions + person.replies + person.assigned + person.escalations + person.reminders;
        const title = `${total} ${total === 1 ? "thing is" : "things are"} waiting for you in ${person.workspace_name}`;
        const url = `${options.webOrigin}/?screen=activity`;
        const made = await tx.query<{ id: string }>(
          "INSERT INTO staff_notifications (workspace_id, membership_id, kind, title, url) VALUES ($1, $2, 'digest', $3, $4) RETURNING id::text AS id",
          [workspaceId, person.id, title, url],
        );
        await tx.query("UPDATE staff_memberships SET digest_sent_on = (now() AT TIME ZONE person_timezone($1))::date WHERE id = $1", [person.id]);
        if (!person.email) {
          await record(tx, workspaceId, made.rows[0]!.id, "email", "skipped", "No email address is on file.");
          continue;
        }
        try {
          await options.sendEmail!({
            to: person.email,
            fromName: `${person.workspace_name} on ${options.brandName ?? "LogaRelay"}`,
            subject: title,
            text: [`${title}:`, "", ...lines, "", `Open your Activity: ${url}`, "", `You get this ${person.digest === "daily" ? "each morning" : "each Monday"} while something is unread. Change it under Preferences in the agent desk.`].join("\n"),
            layout: {
              brand: { name: person.workspace_name, color: person.brand_color },
              preview: lines.map((line) => line.trim()).join(", "),
              heading: title,
              body: ["Here is what is still unread in your Activity."],
              facts: [
                [person.mentions, "Mentions"],
                [person.replies, "Replies"],
                [person.assigned, "Handed to you"],
                [person.escalations, "Escalations"],
                [person.reminders, "Reminders"],
              ]
                .filter(([count]) => (count as number) > 0)
                .map(([count, label]) => ({ label: label as string, value: String(count) })),
              action: { label: "Open your Activity", url },
              note: `You get this ${person.digest === "daily" ? "each morning" : "each Monday"} while something is unread. Change it under Preferences in the agent desk.`,
            },
          });
          await record(tx, workspaceId, made.rows[0]!.id, "email", "sent", null);
          here += 1;
        } catch (error) {
          await record(tx, workspaceId, made.rows[0]!.id, "email", "failed", (error as Error).message.slice(0, 250));
        }
      }
      return here;
    });
  }
  return sent;
}
