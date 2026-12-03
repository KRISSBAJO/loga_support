import { formatPhone, withWorkspace, type Pool, type Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import { recordEvent } from "./tickets.ts";

// One customer across channels.
//
// A person who wrote by email and later on WhatsApp is two customers until
// someone on the team links them: by giving a customer their other email
// address or WhatsApp number, or by merging the two. A merge moves every
// request, message, file, rating and help-center sign-in to the customer
// kept; the other is left only as a pointer, with no address of its own.
// Once linked, a WhatsApp message from that number and a help-center sign-in
// with that email both arrive at the one customer.
//
// Employees are left out: they are linked from the employee directory.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

const audit = (tx: Tx, actor: Actor, action: string, targetId: string, data: object) =>
  tx.query("INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data) VALUES ($1, 'staff', $2, $3, 'contact', $4, $5)", [
    actor.workspaceId, actor.membershipId, action, targetId, JSON.stringify(data),
  ]);

interface ContactRow {
  id: string;
  display_name: string | null;
  email: string | null;
  phone: string | null;
  erased: boolean;
  merged_into_id: string | null;
  employee: boolean;
}

async function contact(tx: Tx, id: string, lock = false): Promise<ContactRow> {
  const { rows } = await tx.query<ContactRow>(
    `SELECT c.id, c.display_name, c.email, c.phone, (c.erased_at IS NOT NULL) AS erased, c.merged_into_id,
            EXISTS (SELECT 1 FROM employees e WHERE e.contact_id = c.id) AS employee
       FROM contacts c WHERE c.id = $1 ${lock ? "FOR UPDATE OF c" : ""}`,
    [id],
  );
  if (!rows[0]) throw notFound("Customer");
  return rows[0];
}

async function summary(tx: Tx, row: Pick<ContactRow, "id" | "display_name" | "email" | "phone">) {
  const counts = await tx.query<{ requests: number; channels: string[] | null }>(
    `SELECT (SELECT count(*)::int FROM tickets WHERE contact_id = $1) AS requests,
            (SELECT array_agg(DISTINCT channel ORDER BY channel) FROM messages WHERE author_contact_id = $1) AS channels`,
    [row.id],
  );
  return {
    id: row.id,
    name: row.display_name,
    email: row.email,
    phone: row.phone ? formatPhone(row.phone) : null,
    requests: counts.rows[0]?.requests ?? 0,
    channels: counts.rows[0]?.channels ?? [],
  };
}

/** A customer, the channels they have used, their requests, and others who may be the same person. */
export async function customerProfile(tx: Tx, id: string) {
  const row = await contact(tx, id);
  if (row.merged_into_id) return { merged_into_id: row.merged_into_id };
  if (row.erased) throw notFound("Customer");
  const requests = await tx.query<{ id: string; reference: string; subject: string; status: string; channel: string | null; created_at: Date }>(
    `SELECT t.id, t.reference, t.subject, t.status, t.created_at,
            (SELECT m.channel FROM messages m WHERE m.ticket_id = t.id AND m.author_type = 'contact' ORDER BY m.created_at LIMIT 1) AS channel
       FROM tickets t WHERE t.contact_id = $1 ORDER BY t.created_at DESC LIMIT 20`,
    [id],
  );
  // Others with the same email address are almost certainly this person; the same name, perhaps.
  const others = await tx.query<ContactRow & { reason: "email" | "name" }>(
    `SELECT c.id, c.display_name, c.email, c.phone, false AS erased, NULL AS merged_into_id, false AS employee,
            CASE WHEN $2::citext IS NOT NULL AND c.email = $2::citext THEN 'email' ELSE 'name' END AS reason
       FROM contacts c
      WHERE c.id <> $1 AND c.erased_at IS NULL AND c.merged_into_id IS NULL AND NOT c.demo_visitor
        AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.contact_id = c.id)
        AND (($2::citext IS NOT NULL AND c.email = $2::citext)
             OR ($3::text IS NOT NULL AND length($3::text) >= 3 AND lower(c.display_name) = lower($3::text)))
      ORDER BY (c.email = $2::citext) DESC NULLS LAST, c.created_at DESC
      LIMIT 5`,
    [id, row.email, row.display_name],
  );
  const accounts = await tx.query<{ channel: string; handle: string | null }>("SELECT channel, handle FROM channel_identities WHERE contact_id = $1 ORDER BY channel", [id]);
  return {
    ...(await summary(tx, row)),
    employee: row.employee,
    // Their Messenger, Instagram and Telegram accounts.
    accounts: accounts.rows,
    recent_requests: requests.rows.map((request) => ({ ...request, created_at: request.created_at.toISOString() })),
    possible_matches: await Promise.all(others.rows.map(async (other) => ({ ...(await summary(tx, other)), reason: other.reason }))),
  };
}

/** "+234 801 234 5678" -> "2348012345678". A number without its country code is refused. */
export function normalizePhone(input: string): string {
  const trimmed = input.trim();
  const digits = trimmed.replace(/[\s().-]/g, "").replace(/^\+/, "").replace(/^00/, "");
  if (!/^[0-9]{8,15}$/.test(digits)) throw new DomainError(422, "invalid_phone", "Enter the WhatsApp number with its country code, for example +234 801 234 5678.");
  if (!trimmed.startsWith("+") && !trimmed.startsWith("00") && digits.startsWith("0")) {
    throw new DomainError(422, "phone_needs_country_code", "Include the country code, for example +234 801 234 5678 rather than 0801 234 5678.");
  }
  return digits;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Gives a customer an email address or a WhatsApp number (or removes one).
 * When another customer already has it, nothing changes: the answer names
 * them, so the two can be merged instead.
 */
export async function setCustomerAddresses(tx: Tx, actor: Actor, id: string, input: { email?: string | null | undefined; phone?: string | null | undefined }) {
  const row = await contact(tx, id, true);
  if (row.erased || row.merged_into_id) throw notFound("Customer");
  if (row.employee) throw new DomainError(422, "employee", "This person is an employee. Change their details in the employee directory.");

  const email = input.email === undefined ? undefined : input.email === null || input.email.trim() === "" ? null : input.email.trim().toLowerCase();
  if (email && (!EMAIL.test(email) || email.length > 320)) throw new DomainError(422, "invalid_email", "That is not an email address.");
  const phone = input.phone === undefined ? undefined : input.phone === null || input.phone.trim() === "" ? null : normalizePhone(input.phone);

  for (const [field, value] of [["email", email], ["phone", phone]] as const) {
    if (!value) continue;
    const taken = await tx.query<ContactRow>(
      `SELECT c.id, c.display_name, c.email, c.phone, false AS erased, NULL AS merged_into_id, false AS employee
         FROM contacts c WHERE c.id <> $1 AND c.${field} = $2 AND c.erased_at IS NULL AND c.merged_into_id IS NULL LIMIT 1`,
      [id, value],
    );
    if (taken.rows[0]) {
      throw new DomainError(409, "customer_exists", field === "email" ? "Another customer has this email address. Merge the two if they are the same person." : "Another customer has this WhatsApp number. Merge the two if they are the same person.", {
        other: await summary(tx, taken.rows[0]),
      });
    }
  }

  const changed: string[] = [];
  if (email !== undefined && email !== row.email) {
    await tx.query("UPDATE contacts SET email = $2, email_undeliverable_at = NULL, email_undeliverable_reason = NULL WHERE id = $1", [id, email]);
    changed.push("email");
  }
  if (phone !== undefined && phone !== row.phone) {
    await tx.query("UPDATE contacts SET phone = $2 WHERE id = $1", [id, phone]);
    changed.push("phone");
  }
  // The audit entry says what changed, never the address itself.
  if (changed.length) await audit(tx, actor, "customer.updated", id, { fields: changed });
  return customerProfile(tx, id);
}

/**
 * Merges the other customer into this one. Everything of theirs moves here;
 * this customer's name, email and number are kept, and the other's fill in
 * whatever this one lacks.
 */
export async function mergeCustomers(pool: Pool, actor: Actor, keepId: string, otherId: string) {
  if (keepId === otherId) throw new DomainError(422, "same_customer", "That is the same customer.");
  // Both must be customers this member of staff can see.
  await withWorkspace(pool, actor.workspaceId, async (tx) => {
    for (const id of [keepId, otherId]) {
      const row = await contact(tx, id);
      if (row.erased || row.merged_into_id) throw notFound("Customer");
    }
  });

  // The move itself sees the whole workspace, so no request of theirs is left behind.
  const moved = await withWorkspace(pool, actor.workspaceId, async (tx) => {
    const [keep, other] = [await contact(tx, keepId, true), await contact(tx, otherId, true)];
    if (keep.erased || keep.merged_into_id || other.erased || other.merged_into_id) throw notFound("Customer");
    if (keep.employee || other.employee) throw new DomainError(422, "employee", "Employees can't be merged here. They are linked from the employee directory.");

    const tickets = (await tx.query<{ id: string }>("SELECT id FROM tickets WHERE contact_id = $1", [otherId])).rows.map((row) => row.id);

    // Where both have a row that may exist once, the kept customer's stays.
    await tx.query(
      `DELETE FROM ticket_participants p WHERE p.contact_id = $2
          AND EXISTS (SELECT 1 FROM ticket_participants k WHERE k.ticket_id = p.ticket_id AND k.contact_id = $1)`,
      [keepId, otherId],
    );
    await tx.query(
      `DELETE FROM article_feedback f WHERE f.contact_id = $2
          AND EXISTS (SELECT 1 FROM article_feedback k WHERE k.article_id = f.article_id AND k.contact_id = $1)`,
      [keepId, otherId],
    );
    await tx.query(
      "DELETE FROM organization_memberships WHERE contact_id = $2 AND EXISTS (SELECT 1 FROM organization_memberships WHERE contact_id = $1)",
      [keepId, otherId],
    );
    for (const [table, column] of [
      ["tickets", "contact_id"],
      ["ticket_participants", "contact_id"],
      ["messages", "author_contact_id"],
      ["notifications", "contact_id"],
      ["attachments", "uploaded_by_contact_id"],
      ["satisfaction_ratings", "contact_id"],
      ["whatsapp_messages", "contact_id"],
      ["social_messages", "contact_id"],
      ["channel_identities", "contact_id"],
      ["contact_identities", "contact_id"],
      ["portal_sessions", "contact_id"],
      ["portal_login_tokens", "contact_id"],
      ["article_feedback", "contact_id"],
      ["organization_memberships", "contact_id"],
    ] as const) {
      await tx.query(`UPDATE ${table} SET ${column} = $1 WHERE ${column} = $2`, [keepId, otherId]);
    }

    // The other's addresses are freed first: a WhatsApp number belongs to one customer.
    await tx.query("UPDATE contacts SET email = NULL, phone = NULL, merged_into_id = $1, merged_at = now() WHERE id = $2", [keepId, otherId]);
    await tx.query(
      `UPDATE contacts SET email = COALESCE(email, $2), phone = COALESCE(phone, $3), display_name = COALESCE(display_name, $4)
        WHERE id = $1`,
      [keepId, other.email, other.phone, other.display_name],
    );

    for (const ticketId of tickets) {
      await recordEvent(tx, actor.workspaceId, ticketId, "customer.merged", { type: "staff", id: actor.membershipId }, { from_contact_id: otherId, into_contact_id: keepId });
    }
    await audit(tx, actor, "customer.merged", keepId, { merged_contact_id: otherId, requests: tickets.length });
    return tickets.length;
  }, { unscoped: true });

  const profile = await withWorkspace(pool, actor.workspaceId, (tx) => customerProfile(tx, keepId));
  return { moved_requests: moved, customer: profile };
}
