import type { Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";

// Custom fields: facts about a request that a team records itself, such as a
// priority, an order number or a due date. An administrator defines them; an
// agent or the connected application fills them in. They are not verified
// context: nobody vouches for them, and they can change.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const FIELD_TYPES = ["text", "number", "select", "checkbox", "date"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type FieldValue = string | number | boolean;
export const MAX_FIELDS = 30;
const MAX_OPTIONS = 50;

export interface FieldDefinition {
  id: string;
  key: string;
  label: string;
  field_type: FieldType;
  options: string[];
  archived: boolean;
}

async function audit(tx: Tx, actor: Actor, action: string, id: string, data: object = {}) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, 'ticket_field', $4, $5)`,
    [actor.workspaceId, actor.membershipId, action, id, JSON.stringify(data)],
  );
}

/** "Order number" becomes order_number. Null when nothing usable is left. */
export function fieldKey(label: string): string | null {
  const key = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z][a-z0-9_]{0,62}$/.test(key) ? key : null;
}

function cleanOptions(type: FieldType, options: string[] | undefined): string[] {
  if (type !== "select") return [];
  const cleaned = [...new Set((options ?? []).map((option) => option.trim()).filter(Boolean))];
  if (cleaned.length === 0) throw new DomainError(422, "options_required", "Add at least one choice.");
  if (cleaned.length > MAX_OPTIONS) throw new DomainError(422, "too_many_options", `A field can have up to ${MAX_OPTIONS} choices.`);
  if (cleaned.some((option) => option.length > 80)) throw new DomainError(422, "option_too_long", "A choice can be up to 80 characters.");
  return cleaned;
}

export async function listFields(tx: Tx, options: { includeArchived?: boolean } = {}): Promise<FieldDefinition[]> {
  const { rows } = await tx.query<FieldDefinition>(
    `SELECT id, key, label, field_type, options, (archived_at IS NOT NULL) AS archived
       FROM ticket_field_definitions
      WHERE $1::boolean OR archived_at IS NULL
      ORDER BY (archived_at IS NOT NULL), position, created_at`,
    [options.includeArchived ?? false],
  );
  return rows;
}

export async function createField(
  tx: Tx,
  actor: Actor,
  input: { label: string; key?: string | undefined; type: FieldType; options?: string[] | undefined },
) {
  const key = input.key ?? fieldKey(input.label);
  if (!key) throw new DomainError(422, "invalid_field_key", "Give the field a name that starts with a letter.");
  const options = cleanOptions(input.type, input.options);

  const active = await tx.query<{ count: number }>("SELECT count(*)::int AS count FROM ticket_field_definitions WHERE archived_at IS NULL");
  if (active.rows[0]!.count >= MAX_FIELDS) {
    throw new DomainError(422, "too_many_fields", `A workspace can have up to ${MAX_FIELDS} fields. Archive one you no longer use.`);
  }
  const taken = await tx.query<{ archived: boolean }>(
    "SELECT (archived_at IS NOT NULL) AS archived FROM ticket_field_definitions WHERE key = $1",
    [key],
  );
  if (taken.rows[0]) {
    throw new DomainError(
      409,
      "field_key_taken",
      taken.rows[0].archived
        ? `An archived field already uses “${key}”. Restore it, or choose another name.`
        : `You already have a field called “${key}”.`,
    );
  }
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO ticket_field_definitions (workspace_id, key, label, field_type, options, position)
     VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(max(position), 0) + 1 FROM ticket_field_definitions))
     RETURNING id`,
    [actor.workspaceId, key, input.label, input.type, options],
  );
  const id = rows[0]!.id;
  await audit(tx, actor, "field.created", id, { key, type: input.type });
  return { id, key };
}

/** The label and choices can change. The key and the type cannot, so stored values keep their meaning. */
export async function updateField(
  tx: Tx,
  actor: Actor,
  fieldId: string,
  change: { label?: string | undefined; options?: string[] | undefined; archived?: boolean | undefined },
): Promise<void> {
  const found = await tx.query<{ field_type: FieldType }>("SELECT field_type FROM ticket_field_definitions WHERE id = $1 FOR UPDATE", [fieldId]);
  const field = found.rows[0];
  if (!field) throw notFound("Field");
  if (change.label !== undefined) {
    await tx.query("UPDATE ticket_field_definitions SET label = $2 WHERE id = $1", [fieldId, change.label]);
  }
  if (change.options !== undefined && field.field_type === "select") {
    await tx.query("UPDATE ticket_field_definitions SET options = $2 WHERE id = $1", [fieldId, cleanOptions("select", change.options)]);
  }
  if (change.archived !== undefined) {
    await tx.query("UPDATE ticket_field_definitions SET archived_at = CASE WHEN $2::boolean THEN COALESCE(archived_at, now()) ELSE NULL END WHERE id = $1", [
      fieldId,
      change.archived,
    ]);
  }
  await audit(tx, actor, "field.updated", fieldId, { fields: Object.keys(change) });
}

/**
 * Checks values against the workspace's fields. Returns what to store and what
 * to clear (a null clears a field). Anything unknown or of the wrong kind is
 * refused, naming the field.
 */
export async function validateFieldValues(
  tx: Tx,
  values: Record<string, unknown>,
): Promise<{ set: Record<string, FieldValue>; clear: string[] }> {
  const definitions = new Map((await listFields(tx)).map((field) => [field.key, field]));
  const set: Record<string, FieldValue> = {};
  const clear: string[] = [];
  const wrong = (key: string, expected: string) =>
    new DomainError(422, "invalid_field_value", `“${definitions.get(key)?.label ?? key}” must be ${expected}.`, { field: key });

  for (const [key, value] of Object.entries(values)) {
    const field = definitions.get(key);
    if (!field) throw new DomainError(422, "unknown_field", `There is no field called “${key}”.`, { field: key });
    if (value === null || value === "") {
      clear.push(key);
      continue;
    }
    switch (field.field_type) {
      case "text":
        if (typeof value !== "string" || value.length > 500) throw wrong(key, "text of up to 500 characters");
        set[key] = value.trim();
        break;
      case "number":
        if (typeof value !== "number" || !Number.isFinite(value)) throw wrong(key, "a number");
        set[key] = value;
        break;
      case "checkbox":
        if (typeof value !== "boolean") throw wrong(key, "true or false");
        set[key] = value;
        break;
      case "select":
        if (typeof value !== "string" || !field.options.includes(value)) throw wrong(key, `one of: ${field.options.join(", ")}`);
        set[key] = value;
        break;
      case "date":
        if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) {
          throw wrong(key, "a date written as YYYY-MM-DD");
        }
        set[key] = value;
        break;
    }
  }
  return { set, clear };
}

/** Writes already-checked values onto a request. */
export async function writeFieldValues(tx: Tx, ticketId: string, values: { set: Record<string, FieldValue>; clear: string[] }): Promise<void> {
  const updated = await tx.query(
    `UPDATE tickets
        SET custom_fields = (custom_fields || $2::jsonb) - $3::text[], version = version + 1, updated_at = now()
      WHERE id = $1`,
    [ticketId, JSON.stringify(values.set), values.clear],
  );
  if (updated.rowCount === 0) throw notFound("Ticket");
}

/** A request's fields as the desk shows them: every active field, with its value or null. */
export async function ticketFields(tx: Tx, ticketId: string) {
  const stored = await tx.query<{ custom_fields: Record<string, FieldValue> }>("SELECT custom_fields FROM tickets WHERE id = $1", [ticketId]);
  const values = stored.rows[0]?.custom_fields ?? {};
  return (await listFields(tx)).map((field) => ({
    key: field.key,
    label: field.label,
    type: field.field_type,
    options: field.options,
    value: values[field.key] ?? null,
  }));
}
