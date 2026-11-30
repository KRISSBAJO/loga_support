import { enqueueJob, JOBS, type NotifyApproverPayload, type Tx } from "@logaxp/db";
import { DomainError, notFound } from "../lib/errors.ts";
import type { CustomerContext } from "../lib/portalAuth.ts";
import { createTicket, recordEvent } from "./tickets.ts";

// Employee Support: a service catalog, the people who may ask, approvals, and
// the tasks of carrying a request out. Who may see a request is not decided
// here: row-level security does that (migration 0016), from the desk and the
// staff member the request arrived with.

interface Actor {
  workspaceId: string;
  membershipId: string;
}

export const EMPLOYEE_APP_SLUG = "employee-portal";
export const FIELD_KINDS = ["text", "textarea", "select", "date", "checkbox"] as const;

export interface ServiceField {
  key: string;
  label: string;
  type: (typeof FIELD_KINDS)[number];
  required: boolean;
  options?: string[] | undefined;
}

async function audit(tx: Tx, actor: Actor, action: string, target: { type: string; id: string }, data: object = {}) {
  await tx.query(
    `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
     VALUES ($1, 'staff', $2, $3, $4, $5, $6)`,
    [actor.workspaceId, actor.membershipId, action, target.type, target.id, JSON.stringify(data)],
  );
}

const fieldKey = (label: string, index: number) =>
  label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || `field_${index + 1}`;

// --- Turning the desk on ---------------------------------------------------------------

/**
 * Creates the employee desk: its own portal application, a first queue and
 * three services to start from. The administrators get access; nobody else
 * does until they are given it. Must run unscoped: it writes the other desk's rows.
 */
export async function enableEmployeeDesk(tx: Tx, actor: Actor): Promise<void> {
  const already = await tx.query<{ on: boolean }>("SELECT employee_desk AS on FROM workspaces");
  if (already.rows[0]!.on) return;
  await tx.query("UPDATE workspaces SET employee_desk = true");

  const application = await tx.query<{ id: string }>(
    `INSERT INTO applications (workspace_id, name, slug) VALUES ($1, 'Employee portal', $2)
     ON CONFLICT (workspace_id, slug) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [actor.workspaceId, EMPLOYEE_APP_SLUG],
  );
  await tx.query(
    "INSERT INTO environments (workspace_id, application_id, name) VALUES ($1, $2, 'production') ON CONFLICT DO NOTHING",
    [actor.workspaceId, application.rows[0]!.id],
  );
  await tx.query("UPDATE staff_memberships SET desks = array_append(desks, 'employee') WHERE role = 'admin' AND NOT ('employee' = ANY (desks))");

  const queue = await tx.query<{ id: string }>(
    "INSERT INTO teams (workspace_id, name, description, is_fallback, desk) VALUES ($1, 'IT help desk', 'Equipment, access and things that are not working', true, 'employee') RETURNING id",
    [actor.workspaceId],
  );
  await tx.query("INSERT INTO team_memberships (workspace_id, team_id, membership_id) VALUES ($1, $2, $3)", [
    actor.workspaceId,
    queue.rows[0]!.id,
    actor.membershipId,
  ]);

  // Starting points, to rename or archive: one that needs approval, one problem report, one confidential.
  const starters: { name: string; description: string; kind: string; fields: ServiceField[]; approval: boolean; confidential: boolean; tasks: string[]; team: boolean }[] = [
    {
      name: "New laptop or equipment",
      description: "Ask for a computer, phone or other equipment.",
      kind: "service",
      fields: [
        { key: "what", label: "What do you need?", type: "text", required: true },
        { key: "why", label: "What is it for?", type: "textarea", required: true },
        { key: "needed_by", label: "Needed by", type: "date", required: false },
      ],
      approval: true,
      confidential: false,
      tasks: ["Order it", "Set it up", "Hand it over"],
      team: true,
    },
    {
      name: "Something is not working",
      description: "Report a problem with a computer, an account or an application.",
      kind: "problem",
      fields: [
        { key: "what", label: "What is not working?", type: "text", required: true },
        { key: "details", label: "What happens, and since when?", type: "textarea", required: true },
      ],
      approval: false,
      confidential: false,
      tasks: [],
      team: true,
    },
    {
      name: "Speak to HR in confidence",
      description: "A private matter. Only the HR staff named on this service can see it.",
      kind: "service",
      fields: [{ key: "about", label: "What would you like to talk about?", type: "textarea", required: true }],
      approval: false,
      confidential: true,
      tasks: [],
      team: false,
    },
  ];
  for (const [position, starter] of starters.entries()) {
    const service = await tx.query<{ id: string }>(
      `INSERT INTO services (workspace_id, name, description, kind, fields, team_id, requires_approval, confidential, task_templates, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        actor.workspaceId,
        starter.name,
        starter.description,
        starter.kind,
        JSON.stringify(starter.fields),
        starter.team ? queue.rows[0]!.id : null,
        starter.approval,
        starter.confidential,
        starter.tasks,
        position,
      ],
    );
    await tx.query("INSERT INTO service_staff (workspace_id, service_id, membership_id) VALUES ($1, $2, $3)", [
      actor.workspaceId,
      service.rows[0]!.id,
      actor.membershipId,
    ]);
  }
  await audit(tx, actor, "employee_desk.enabled", { type: "workspace", id: actor.workspaceId });
}

// --- What an administrator sets up -------------------------------------------------------

/** Run unscoped: an administrator sets this up from either desk. */
export async function employeeDeskOverview(tx: Tx) {
  const workspace = await tx.query<{ enabled: boolean; slug: string }>("SELECT employee_desk AS enabled, slug::text AS slug FROM workspaces");
  const services = await tx.query(
    `SELECT s.id, s.name, s.description, s.kind, s.fields, s.team_id, s.requires_approval, s.confidential,
            s.default_approver_id, s.task_templates, (s.archived_at IS NOT NULL) AS archived,
            COALESCE((SELECT array_agg(ss.membership_id::text) FROM service_staff ss WHERE ss.service_id = s.id), '{}') AS staff_ids
       FROM services s
      ORDER BY (s.archived_at IS NOT NULL), s.position, s.created_at`,
  );
  const employees = await tx.query(
    `SELECT e.id, c.display_name AS name, c.email::text AS email, e.department, e.manager_id, (e.deactivated_at IS NULL) AS active,
            CASE WHEN e.approvals_delegate_until >= current_date THEN e.approvals_delegate_id END AS delegate_id,
            CASE WHEN e.approvals_delegate_until >= current_date THEN e.approvals_delegate_until::text END AS delegate_until
       FROM employees e JOIN contacts c ON c.id = e.contact_id
      ORDER BY (e.deactivated_at IS NOT NULL), lower(c.display_name)`,
  );
  const staff = await tx.query(
    "SELECT id, display_name, role, desks FROM staff_memberships WHERE deactivated_at IS NULL ORDER BY lower(display_name)",
  );
  const queues = await tx.query("SELECT id, name FROM teams WHERE desk = 'employee' ORDER BY is_fallback DESC, lower(name)");
  return { ...workspace.rows[0]!, services: services.rows, employees: employees.rows, staff: staff.rows, queues: queues.rows };
}

export interface ServiceInput {
  name?: string | undefined;
  description?: string | null | undefined;
  kind?: "service" | "problem" | undefined;
  fields?: { label: string; type: ServiceField["type"]; required?: boolean | undefined; options?: string[] | undefined }[] | undefined;
  teamId?: string | null | undefined;
  requiresApproval?: boolean | undefined;
  confidential?: boolean | undefined;
  defaultApproverId?: string | null | undefined;
  taskTemplates?: string[] | undefined;
  staffIds?: string[] | undefined;
  archived?: boolean | undefined;
}

function cleanFields(fields: NonNullable<ServiceInput["fields"]>): ServiceField[] {
  const used = new Set<string>();
  return fields.map((field, index) => {
    let key = fieldKey(field.label, index);
    while (used.has(key)) key = `${key}_${index + 1}`;
    used.add(key);
    const options = field.type === "select" ? [...new Set((field.options ?? []).map((option) => option.trim()).filter(Boolean))] : undefined;
    if (field.type === "select" && (!options || options.length === 0)) {
      throw new DomainError(422, "options_required", `“${field.label}” needs at least one choice.`);
    }
    return { key, label: field.label.trim(), type: field.type, required: field.required ?? false, ...(options ? { options } : {}) };
  });
}

/** Creates a service, or changes one. Run unscoped. */
export async function saveService(tx: Tx, actor: Actor, serviceId: string | null, input: ServiceInput): Promise<{ id: string }> {
  let id = serviceId;
  if (id) {
    if ((await tx.query("SELECT 1 FROM services WHERE id = $1 FOR UPDATE", [id])).rowCount === 0) throw notFound("Service");
  } else {
    if (!input.name) throw new DomainError(422, "name_required", "Give the service a name.");
    try {
      await tx.query("SAVEPOINT new_service");
      id = (await tx.query<{ id: string }>(
        "INSERT INTO services (workspace_id, name, position) VALUES ($1, $2, (SELECT COALESCE(max(position), 0) + 1 FROM services)) RETURNING id",
        [actor.workspaceId, input.name],
      )).rows[0]!.id;
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
      await tx.query("ROLLBACK TO SAVEPOINT new_service");
      throw new DomainError(409, "service_name_taken", `You already have a service called “${input.name}”.`);
    }
  }

  const set = async (column: string, value: unknown) => tx.query(`UPDATE services SET ${column} = $2 WHERE id = $1`, [id, value]);
  if (serviceId && input.name !== undefined) {
    try {
      await tx.query("SAVEPOINT rename_service");
      await set("name", input.name);
    } catch (error) {
      if ((error as { code?: string }).code !== "23505") throw error;
      await tx.query("ROLLBACK TO SAVEPOINT rename_service");
      throw new DomainError(409, "service_name_taken", `You already have a service called “${input.name}”.`);
    }
  }
  if (input.description !== undefined) await set("description", input.description);
  if (input.kind !== undefined) await set("kind", input.kind);
  if (input.fields !== undefined) await set("fields", JSON.stringify(cleanFields(input.fields)));
  if (input.requiresApproval !== undefined) await set("requires_approval", input.requiresApproval);
  if (input.confidential !== undefined) await set("confidential", input.confidential);
  if (input.taskTemplates !== undefined) await set("task_templates", input.taskTemplates.map((title) => title.trim()).filter(Boolean));
  if (input.archived !== undefined) await tx.query("UPDATE services SET archived_at = CASE WHEN $2::boolean THEN COALESCE(archived_at, now()) ELSE NULL END WHERE id = $1", [id, input.archived]);
  if (input.teamId !== undefined) {
    if (input.teamId && (await tx.query("SELECT 1 FROM teams WHERE id = $1 AND desk = 'employee'", [input.teamId])).rowCount === 0) {
      throw new DomainError(422, "unknown_queue", "That queue is not one of the employee desk's.");
    }
    await set("team_id", input.teamId);
  }
  if (input.defaultApproverId !== undefined) {
    if (input.defaultApproverId && (await tx.query("SELECT 1 FROM employees WHERE id = $1 AND deactivated_at IS NULL", [input.defaultApproverId])).rowCount === 0) {
      throw new DomainError(422, "unknown_approver", "That approver is not a current employee.");
    }
    await set("default_approver_id", input.defaultApproverId);
  }
  if (input.staffIds !== undefined) {
    await tx.query("DELETE FROM service_staff WHERE service_id = $1", [id]);
    // Only people who work here now, and only ones given the employee desk.
    await tx.query(
      `INSERT INTO service_staff (workspace_id, service_id, membership_id)
       SELECT $1, $2, m.id FROM staff_memberships m
        WHERE m.id = ANY ($3::uuid[]) AND m.deactivated_at IS NULL AND 'employee' = ANY (m.desks)`,
      [actor.workspaceId, id, input.staffIds],
    );
  }

  // A confidential case is for the named staff only, so it cannot also go to a manager for a decision.
  const final = await tx.query<{ confidential: boolean; requires_approval: boolean }>("SELECT confidential, requires_approval FROM services WHERE id = $1", [id]);
  if (final.rows[0]!.confidential && final.rows[0]!.requires_approval) {
    throw new DomainError(422, "confidential_approval", "A confidential service cannot need approval: the approver would see the case.");
  }
  await audit(tx, actor, serviceId ? "service.updated" : "service.created", { type: "service", id: id! }, { fields: Object.keys(input) });
  return { id: id! };
}

export interface EmployeeInput {
  name?: string | undefined;
  email?: string | undefined;
  department?: string | null | undefined;
  managerId?: string | null | undefined;
  active?: boolean | undefined;
}

/** Adds someone who may use the employee portal, or changes their details. Run unscoped. */
export async function saveEmployee(tx: Tx, actor: Actor, employeeId: string | null, input: EmployeeInput): Promise<{ id: string }> {
  let id = employeeId;
  if (!id) {
    if (!input.name || !input.email) throw new DomainError(422, "details_required", "An employee needs a name and a work email address.");
    const email = input.email.trim().toLowerCase();
    const existing = await tx.query(
      "SELECT 1 FROM employees e JOIN contacts c ON c.id = e.contact_id WHERE c.email = $1",
      [email],
    );
    if (existing.rowCount) throw new DomainError(409, "employee_exists", "Someone with that email address is already listed.");
    const application = await tx.query<{ id: string }>("SELECT id FROM applications WHERE slug = $1", [EMPLOYEE_APP_SLUG]);
    if (!application.rows[0]) throw new DomainError(422, "desk_not_enabled", "Turn on the employee desk first.");
    const contact = await tx.query<{ id: string }>(
      "INSERT INTO contacts (workspace_id, email, display_name) VALUES ($1, $2, $3) RETURNING id",
      [actor.workspaceId, email, input.name],
    );
    await tx.query(
      "INSERT INTO contact_identities (workspace_id, contact_id, application_id, external_user_id) VALUES ($1, $2, $3, $4)",
      [actor.workspaceId, contact.rows[0]!.id, application.rows[0].id, `employee:${email}`],
    );
    id = (await tx.query<{ id: string }>("INSERT INTO employees (workspace_id, contact_id) VALUES ($1, $2) RETURNING id", [
      actor.workspaceId,
      contact.rows[0]!.id,
    ])).rows[0]!.id;
  } else {
    if ((await tx.query("SELECT 1 FROM employees WHERE id = $1 FOR UPDATE", [id])).rowCount === 0) throw notFound("Employee");
    if (input.name !== undefined) {
      await tx.query("UPDATE contacts SET display_name = $2 WHERE id = (SELECT contact_id FROM employees WHERE id = $1)", [id, input.name]);
    }
  }
  if (input.department !== undefined) await tx.query("UPDATE employees SET department = $2 WHERE id = $1", [id, input.department]);
  if (input.managerId !== undefined) {
    if (input.managerId === id) throw new DomainError(422, "own_manager", "Someone cannot be their own manager.");
    if (input.managerId && (await tx.query("SELECT 1 FROM employees WHERE id = $1 AND deactivated_at IS NULL", [input.managerId])).rowCount === 0) {
      throw new DomainError(422, "unknown_manager", "That manager is not a current employee.");
    }
    await tx.query("UPDATE employees SET manager_id = $2 WHERE id = $1", [id, input.managerId]);
  }
  if (input.active !== undefined) {
    await tx.query("UPDATE employees SET deactivated_at = CASE WHEN $2::boolean THEN NULL ELSE COALESCE(deactivated_at, now()) END WHERE id = $1", [id, input.active]);
    // Someone who has left is signed out of the portal at once.
    if (!input.active) await tx.query("UPDATE portal_sessions SET revoked_at = now() WHERE contact_id = (SELECT contact_id FROM employees WHERE id = $1) AND revoked_at IS NULL", [id]);
  }
  await audit(tx, actor, employeeId ? "employee.updated" : "employee.added", { type: "employee", id: id! }, { fields: Object.keys(input) });
  return { id: id! };
}

// --- Importing a list of employees ----------------------------------------------------

export interface ImportRow {
  name: string;
  email: string;
  department?: string | null | undefined;
  /** The email address of this person's manager, who is in the file or already listed. */
  managerEmail?: string | null | undefined;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_IMPORT_ROWS = 5000;

/**
 * Adds a file's worth of employees, or brings the ones already listed up to
 * date, matching on email address. The whole file is checked first: if any
 * line is wrong, nothing is changed and every problem is reported with its
 * line, so the file can be fixed and sent again. Run unscoped.
 */
export async function importEmployees(tx: Tx, actor: Actor, rows: ImportRow[]): Promise<{ added: number; updated: number }> {
  const listed = await tx.query<{ id: string; email: string }>("SELECT e.id, lower(c.email::text) AS email FROM employees e JOIN contacts c ON c.id = e.contact_id");
  const known = new Map(listed.rows.map((row) => [row.email, row.id]));
  const clean = rows.map((row) => ({
    name: row.name.trim(),
    email: row.email.trim().toLowerCase(),
    department: row.department?.trim() || null,
    managerEmail: row.managerEmail?.trim().toLowerCase() || null,
  }));

  const problems: { line: number; message: string }[] = [];
  const inFile = new Set<string>();
  for (const [index, row] of clean.entries()) {
    const line = index + 1;
    if (!row.name) problems.push({ line, message: "The name is missing." });
    if (row.name.length > 120) problems.push({ line, message: "The name is longer than 120 characters." });
    if (!row.email) problems.push({ line, message: "The email address is missing." });
    else if (!EMAIL.test(row.email) || row.email.length > 254) problems.push({ line, message: `"${row.email}" is not an email address.` });
    else if (inFile.has(row.email)) problems.push({ line, message: `${row.email} is in the file more than once.` });
    inFile.add(row.email);
    if (row.department && row.department.length > 80) problems.push({ line, message: "The department is longer than 80 characters." });
  }
  for (const [index, row] of clean.entries()) {
    if (!row.managerEmail) continue;
    if (row.managerEmail === row.email) problems.push({ line: index + 1, message: "Someone cannot be their own manager." });
    else if (!inFile.has(row.managerEmail) && !known.has(row.managerEmail)) {
      problems.push({ line: index + 1, message: `The manager ${row.managerEmail} is not in the file and is not already listed.` });
    }
  }
  if (problems.length > 0) {
    throw new DomainError(422, "import_problems", `${problems.length === 1 ? "One line needs" : `${problems.length} lines need`} fixing. Nothing was imported.`, {
      problems: problems.slice(0, 50),
    });
  }

  // The whole list in a few statements, not a few per person: thousands of people take seconds.
  const fresh = clean.filter((row) => !known.has(row.email));
  const already = clean.filter((row) => known.has(row.email));
  const column = <K extends keyof (typeof clean)[number]>(rows: typeof clean, key: K) => rows.map((row) => row[key]);

  if (fresh.length > 0) {
    const application = await tx.query<{ id: string }>("SELECT id FROM applications WHERE slug = $1", [EMPLOYEE_APP_SLUG]);
    if (!application.rows[0]) throw new DomainError(422, "desk_not_enabled", "Turn on the employee desk first.");
    const added = await tx.query<{ id: string; email: string }>(
      `WITH input AS (SELECT * FROM unnest($2::text[], $3::text[], $4::text[]) AS r(email, name, department)),
            made AS (INSERT INTO contacts (workspace_id, email, display_name) SELECT $1, email, name FROM input RETURNING id, email::text AS email),
            known_as AS (INSERT INTO contact_identities (workspace_id, contact_id, application_id, external_user_id)
                         SELECT $1, made.id, $5, 'employee:' || made.email FROM made),
            listed AS (INSERT INTO employees (workspace_id, contact_id, department)
                       SELECT $1, made.id, input.department FROM made JOIN input ON input.email = made.email
                       RETURNING id, contact_id)
       SELECT listed.id, lower(made.email) AS email FROM listed JOIN made ON made.id = listed.contact_id`,
      [actor.workspaceId, column(fresh, "email"), column(fresh, "name"), column(fresh, "department"), application.rows[0].id],
    );
    for (const row of added.rows) known.set(row.email, row.id);
    await tx.query(
      `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
       SELECT $1, 'staff', $2, 'employee.added', 'employee', id, '{"fields":["name","email","department"],"by":"import"}'::jsonb FROM unnest($3::uuid[]) AS id`,
      [actor.workspaceId, actor.membershipId, added.rows.map((row) => row.id)],
    );
  }
  if (already.length > 0) {
    const ids = already.map((row) => known.get(row.email)!);
    await tx.query(
      `UPDATE contacts c SET display_name = r.name
         FROM unnest($1::uuid[], $2::text[]) AS r(id, name) JOIN employees e ON e.id = r.id
        WHERE c.id = e.contact_id`,
      [ids, column(already, "name")],
    );
    await tx.query("UPDATE employees e SET department = r.department FROM unnest($1::uuid[], $2::text[]) AS r(id, department) WHERE e.id = r.id", [
      ids,
      column(already, "department"),
    ]);
    await tx.query(
      `INSERT INTO audit_log (workspace_id, actor_type, actor_id, action, target_type, target_id, data)
       SELECT $1, 'staff', $2, 'employee.updated', 'employee', id, '{"fields":["name","department"],"by":"import"}'::jsonb FROM unnest($3::uuid[]) AS id`,
      [actor.workspaceId, actor.membershipId, ids],
    );
  }
  // Managers last, when everyone in the file exists. A line with no manager leaves the one already set.
  const managed = clean.filter((row) => row.managerEmail);
  if (managed.length > 0) {
    await tx.query("UPDATE employees e SET manager_id = r.manager FROM unnest($1::uuid[], $2::uuid[]) AS r(id, manager) WHERE e.id = r.id", [
      managed.map((row) => known.get(row.email)!),
      managed.map((row) => known.get(row.managerEmail!)!),
    ]);
  }
  await audit(tx, actor, "employees.imported", { type: "workspace", id: actor.workspaceId }, { added: fresh.length, updated: already.length });
  return { added: fresh.length, updated: already.length };
}

// --- Handing approvals to a colleague while away -----------------------------------------

/**
 * Who should decide, given who would normally: their stand-in, if they have
 * handed their approvals to someone until a day that has not passed, and that
 * someone is still here and is not the person asking.
 */
async function standIn(tx: Tx, approverId: string, requesterId: string): Promise<{ id: string; from: string | null }> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT d.id FROM employees e JOIN employees d ON d.id = e.approvals_delegate_id AND d.deactivated_at IS NULL
      WHERE e.id = $1 AND e.approvals_delegate_until >= current_date AND d.id <> $2`,
    [approverId, requesterId],
  );
  return rows[0] ? { id: rows[0].id, from: approverId } : { id: approverId, from: null };
}

/** Where someone's approvals are going, and who they could go to. */
export async function delegation(tx: Tx, employeeId: string) {
  const mine = await tx.query<{ delegate_id: string | null; delegate_name: string | null; until: string | null }>(
    `SELECT e.approvals_delegate_id AS delegate_id, c.display_name AS delegate_name, e.approvals_delegate_until::text AS until
       FROM employees e
       LEFT JOIN employees d ON d.id = e.approvals_delegate_id
       LEFT JOIN contacts c ON c.id = d.contact_id
      WHERE e.id = $1 AND (e.approvals_delegate_until IS NULL OR e.approvals_delegate_until >= current_date)`,
    [employeeId],
  );
  const people = await tx.query<{ id: string; name: string | null }>(
    `SELECT e.id, c.display_name AS name FROM employees e JOIN contacts c ON c.id = e.contact_id
      WHERE e.deactivated_at IS NULL AND e.id <> $1 ORDER BY lower(c.display_name)`,
    [employeeId],
  );
  const row = mine.rows[0];
  return { delegate: row?.delegate_id ? { id: row.delegate_id, name: row.delegate_name } : null, until: row?.delegate_id ? row.until : null, people: people.rows };
}

/**
 * Hands someone's approvals to a colleague until a day, or takes them back
 * (delegateId null). What is already waiting for them moves to the colleague
 * and the colleague is told; taking them back moves nothing, so a decision the
 * colleague is in the middle of stays theirs.
 */
export async function setDelegation(
  tx: Tx,
  workspaceId: string,
  employeeId: string,
  input: { delegateId: string | null; until: string | null },
): Promise<void> {
  if ((await tx.query("SELECT 1 FROM employees WHERE id = $1 FOR UPDATE", [employeeId])).rowCount === 0) throw notFound("Employee");
  if (!input.delegateId) {
    await tx.query("UPDATE employees SET approvals_delegate_id = NULL, approvals_delegate_until = NULL WHERE id = $1", [employeeId]);
    return;
  }
  if (input.delegateId === employeeId) throw new DomainError(422, "invalid_delegate", "Choose someone other than yourself.");
  if ((await tx.query("SELECT 1 FROM employees WHERE id = $1 AND deactivated_at IS NULL", [input.delegateId])).rowCount === 0) {
    throw new DomainError(422, "invalid_delegate", "That person is not a current employee.");
  }
  const day = await tx.query<{ ok: boolean }>("SELECT $1::date BETWEEN current_date AND current_date + 366 AS ok", [input.until]);
  if (!input.until || !day.rows[0]!.ok) throw new DomainError(422, "invalid_until", "Choose a last day between today and a year from now.");

  await tx.query("UPDATE employees SET approvals_delegate_id = $2, approvals_delegate_until = $3 WHERE id = $1", [employeeId, input.delegateId, input.until]);
  // What is already waiting goes too, except a request the colleague made themselves.
  const moved = await tx.query<{ id: string; ticket_id: string }>(
    `UPDATE approvals a SET approver_employee_id = $2, delegated_from_employee_id = COALESCE(a.delegated_from_employee_id, $1), reminded_at = NULL, reminders = 0
       FROM tickets t
      WHERE a.approver_employee_id = $1 AND a.status = 'pending' AND t.id = a.ticket_id
        AND t.contact_id <> (SELECT contact_id FROM employees WHERE id = $2)
  RETURNING a.id, a.ticket_id`,
    [employeeId, input.delegateId],
  );
  for (const approval of moved.rows) {
    await recordEvent(tx, workspaceId, approval.ticket_id, "approval.delegated", { type: "system", id: null }, { from: employeeId, to: input.delegateId });
    await enqueueJob(tx, JOBS.notifyApprover, { workspaceId, approvalId: approval.id } satisfies NotifyApproverPayload);
  }
}

// --- The employee portal ---------------------------------------------------------------

/** What an employee can ask for. Only the question forms: never who handles them. */
export async function listCatalog(tx: Tx) {
  const { rows } = await tx.query(
    `SELECT id, name, description, kind, fields, requires_approval, confidential
       FROM services WHERE archived_at IS NULL ORDER BY position, created_at`,
  );
  return rows;
}

async function createTasks(tx: Tx, workspaceId: string, ticketId: string, titles: string[]) {
  for (const [position, title] of titles.entries()) {
    await tx.query("INSERT INTO fulfilment_tasks (workspace_id, ticket_id, title, position) VALUES ($1, $2, $3, $4)", [workspaceId, ticketId, title, position]);
  }
}

/**
 * An employee asks for a service. Their answers are checked against the
 * service's form; a service that needs approval waits for the requester's
 * manager before any work begins.
 */
export async function submitServiceRequest(
  tx: Tx,
  employee: CustomerContext & { employeeId: string },
  input: { serviceId: string; values: Record<string, unknown>; attachmentIds?: string[] | undefined },
) {
  const found = await tx.query<{
    id: string;
    name: string;
    fields: ServiceField[];
    team_id: string | null;
    requires_approval: boolean;
    confidential: boolean;
    default_approver_id: string | null;
    task_templates: string[];
  }>("SELECT id, name, fields, team_id, requires_approval, confidential, default_approver_id, task_templates FROM services WHERE id = $1 AND archived_at IS NULL", [
    input.serviceId,
  ]);
  const service = found.rows[0];
  if (!service) throw notFound("Service");

  const answers: { label: string; value: string | boolean }[] = [];
  for (const field of service.fields) {
    const value = input.values[field.key];
    const empty = value === undefined || value === null || value === "";
    if (empty) {
      if (field.required) throw new DomainError(422, "answer_required", `Please answer “${field.label}”.`, { field: field.key });
      continue;
    }
    if (field.type === "checkbox") {
      if (typeof value !== "boolean") throw new DomainError(422, "invalid_answer", `“${field.label}” must be yes or no.`, { field: field.key });
      answers.push({ label: field.label, value });
      continue;
    }
    if (typeof value !== "string" || value.length > 5_000) throw new DomainError(422, "invalid_answer", `“${field.label}” is not a valid answer.`, { field: field.key });
    if (field.type === "select" && !(field.options ?? []).includes(value)) {
      throw new DomainError(422, "invalid_answer", `Choose one of the options for “${field.label}”.`, { field: field.key });
    }
    if (field.type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new DomainError(422, "invalid_answer", `“${field.label}” must be a date.`, { field: field.key });
    }
    answers.push({ label: field.label, value: value.trim() });
  }

  // Who decides, if anyone must: the requester's manager, else the service's own approver.
  let approverId: string | null = null;
  let delegatedFrom: string | null = null;
  if (service.requires_approval) {
    const manager = await tx.query<{ id: string | null }>(
      `SELECT m.id FROM employees e
         LEFT JOIN employees m ON m.id = e.manager_id AND m.deactivated_at IS NULL
        WHERE e.id = $1`,
      [employee.employeeId],
    );
    approverId = manager.rows[0]?.id ?? service.default_approver_id;
    if (!approverId || approverId === employee.employeeId) {
      throw new DomainError(422, "no_approver", "This needs approval and nobody is set to approve your requests. Please ask your administrator.");
    }
    // Away, with their approvals handed to a colleague: the colleague decides.
    const deciding = await standIn(tx, approverId, employee.employeeId);
    approverId = deciding.id;
    delegatedFrom = deciding.from;
  }

  const first = answers.find((answer) => typeof answer.value === "string")?.value as string | undefined;
  const subject = first ? `${service.name}: ${first.replace(/\s+/g, " ").slice(0, 120)}` : service.name;
  const body = answers.map((answer) => `${answer.label}\n${answer.value === true ? "Yes" : answer.value === false ? "No" : answer.value}`).join("\n\n") || service.name;

  const ticket = await createTicket(tx, {
    workspaceId: employee.workspaceId,
    applicationId: employee.applicationId,
    environmentId: employee.environmentId,
    customer: { contactId: employee.contactId },
    subject,
    body,
    contextSource: "identity_token",
    channel: "portal",
    actor: { type: "contact", id: employee.contactId },
    attachments: { ids: input.attachmentIds ?? [], uploader: { type: "contact", contactId: employee.contactId } },
  });
  await tx.query(
    `UPDATE tickets SET service_id = $2, confidential = $3, team_id = $4, form_values = $5,
            waiting_on = CASE WHEN $6::boolean THEN 'third_party' ELSE waiting_on END
      WHERE id = $1`,
    [ticket.id, service.id, service.confidential, service.team_id, JSON.stringify(answers), approverId !== null],
  );

  if (approverId) {
    const approval = await tx.query<{ id: string }>(
      "INSERT INTO approvals (workspace_id, ticket_id, approver_employee_id, delegated_from_employee_id) VALUES ($1, $2, $3, $4) RETURNING id",
      [employee.workspaceId, ticket.id, approverId, delegatedFrom],
    );
    await recordEvent(tx, employee.workspaceId, ticket.id, "approval.requested", { type: "contact", id: employee.contactId });
    await enqueueJob(tx, JOBS.notifyApprover, { workspaceId: employee.workspaceId, approvalId: approval.rows[0]!.id } satisfies NotifyApproverPayload);
  } else {
    await createTasks(tx, employee.workspaceId, ticket.id, service.task_templates);
  }
  return { reference: ticket.reference, needs_approval: approverId !== null };
}

/**
 * The decisions waiting on this person. An approver is not an agent: they get
 * who is asking, for what, and the answers given. Not the request itself, not
 * its conversation, not its reference.
 */
export async function listApprovals(tx: Tx, employeeId: string) {
  const { rows } = await tx.query(
    `SELECT a.id, a.created_at, s.name AS service, c.display_name AS requester, e.department, t.form_values AS answers,
            -- Whose decision it is, when this person is making it for a colleague who is away.
            (SELECT fc.display_name FROM employees f JOIN contacts fc ON fc.id = f.contact_id WHERE f.id = a.delegated_from_employee_id) AS on_behalf_of
       FROM approvals a
       JOIN tickets t ON t.id = a.ticket_id
       JOIN services s ON s.id = t.service_id
       JOIN contacts c ON c.id = t.contact_id
       LEFT JOIN employees e ON e.contact_id = t.contact_id
      WHERE a.approver_employee_id = $1 AND a.status = 'pending'
      ORDER BY a.created_at`,
    [employeeId],
  );
  return rows;
}

export async function decideApproval(
  tx: Tx,
  employee: CustomerContext & { employeeId: string },
  approvalId: string,
  decision: "approved" | "declined",
  note: string | null,
): Promise<void> {
  const found = await tx.query<{ ticket_id: string; approver_name: string | null; task_templates: string[] }>(
    `UPDATE approvals a SET status = $3, note = $4, decided_at = now()
       FROM tickets t, services s, contacts c
      WHERE a.id = $1 AND a.approver_employee_id = $2 AND a.status = 'pending'
        AND t.id = a.ticket_id AND s.id = t.service_id AND c.id = $5
  RETURNING a.ticket_id, c.display_name AS approver_name, s.task_templates`,
    [approvalId, employee.employeeId, decision, note, employee.contactId],
  );
  const approval = found.rows[0];
  // Not theirs, already decided, or not there: the same answer.
  if (!approval) throw notFound("Approval");

  const by = approval.approver_name ?? "your manager";
  const text = decision === "approved" ? `Approved by ${by}.` : `Declined by ${by}.`;
  const message = await tx.query<{ id: string }>(
    `INSERT INTO messages (workspace_id, ticket_id, author_type, channel, visibility, body)
     VALUES ($1, $2, 'system', 'portal', 'public', $3) RETURNING id`,
    [employee.workspaceId, approval.ticket_id, note ? `${text}\n\n${note}` : text],
  );
  if (decision === "approved") {
    await tx.query("UPDATE tickets SET waiting_on = 'team', version = version + 1, updated_at = now() WHERE id = $1", [approval.ticket_id]);
    await createTasks(tx, employee.workspaceId, approval.ticket_id, approval.task_templates);
  } else {
    await tx.query(
      `UPDATE tickets SET status = 'resolved', resolved_at = now(), resolution_reason = 'Declined by approver',
              reopen_until = NULL, next_response_due_at = NULL, version = version + 1, updated_at = now()
        WHERE id = $1`,
      [approval.ticket_id],
    );
  }
  await recordEvent(tx, employee.workspaceId, approval.ticket_id, `approval.${decision}`, { type: "contact", id: employee.contactId }, {
    message_id: message.rows[0]!.id,
  });
}

/** For the requester: where their request has got to. */
export async function requestProgress(tx: Tx, employee: CustomerContext, reference: string) {
  const found = await tx.query<{ id: string; service: string | null }>(
    `SELECT t.id, s.name AS service FROM tickets t LEFT JOIN services s ON s.id = t.service_id
      WHERE t.reference = $1 AND t.contact_id = $2`,
    [reference, employee.contactId],
  );
  const ticket = found.rows[0];
  if (!ticket) throw notFound("Request");
  const approval = await tx.query(
    `SELECT a.status, a.note, a.decided_at, c.display_name AS approver
       FROM approvals a JOIN employees e ON e.id = a.approver_employee_id JOIN contacts c ON c.id = e.contact_id
      WHERE a.ticket_id = $1`,
    [ticket.id],
  );
  const tasks = await tx.query<{ total: number; done: number }>(
    "SELECT count(*)::int AS total, count(done_at)::int AS done FROM fulfilment_tasks WHERE ticket_id = $1",
    [ticket.id],
  );
  return { service: ticket.service, approval: approval.rows[0] ?? null, tasks: tasks.rows[0]! };
}

// --- The agent's side ------------------------------------------------------------------

/** What an employee request adds to the desk's view of a ticket. Null for a customer's ticket. */
export async function employeeRequestDetail(tx: Tx, ticketId: string) {
  const found = await tx.query<{ service_id: string | null; answers: unknown; contact_id: string }>(
    "SELECT service_id, form_values AS answers, contact_id FROM tickets WHERE id = $1 AND desk = 'employee'",
    [ticketId],
  );
  const ticket = found.rows[0];
  if (!ticket?.service_id) return null;
  const service = await tx.query("SELECT id, name, kind, confidential FROM services WHERE id = $1", [ticket.service_id]);
  const requester = await tx.query(
    `SELECT e.department, mc.display_name AS manager
       FROM employees e
       LEFT JOIN employees m ON m.id = e.manager_id
       LEFT JOIN contacts mc ON mc.id = m.contact_id
      WHERE e.contact_id = $1`,
    [ticket.contact_id],
  );
  const approval = await tx.query(
    `SELECT a.status, a.note, a.created_at, a.decided_at, c.display_name AS approver
       FROM approvals a JOIN employees e ON e.id = a.approver_employee_id JOIN contacts c ON c.id = e.contact_id
      WHERE a.ticket_id = $1`,
    [ticketId],
  );
  const tasks = await tx.query(
    `SELECT k.id, k.title, k.assignee_id, m.display_name AS assignee_name, k.due_on::text AS due_on, k.done_at
       FROM fulfilment_tasks k LEFT JOIN staff_memberships m ON m.id = k.assignee_id
      WHERE k.ticket_id = $1 ORDER BY k.position, k.created_at`,
    [ticketId],
  );
  return {
    service: service.rows[0]!,
    requester: requester.rows[0] ?? { department: null, manager: null },
    answers: ticket.answers,
    approval: approval.rows[0] ?? null,
    tasks: tasks.rows,
  };
}

export interface TaskInput {
  title?: string | undefined;
  assigneeId?: string | null | undefined;
  dueOn?: string | null | undefined;
  done?: boolean | undefined;
}

async function checkAssignee(tx: Tx, ticketId: string, assigneeId: string | null | undefined) {
  if (!assigneeId) return;
  const allowed = await tx.query<{ ok: boolean }>(
    "SELECT staff_can_see($2, t.desk, t.service_id, t.confidential) AS ok FROM tickets t WHERE t.id = $1",
    [ticketId, assigneeId],
  );
  if (!allowed.rows[0]?.ok) throw new DomainError(422, "unknown_assignee", "That person cannot see this request, so it cannot be given to them.");
}

export async function addTask(tx: Tx, actor: Actor, ticketId: string, input: TaskInput & { title: string }) {
  if ((await tx.query("SELECT 1 FROM tickets WHERE id = $1 AND desk = 'employee'", [ticketId])).rowCount === 0) throw notFound("Ticket");
  await checkAssignee(tx, ticketId, input.assigneeId);
  const { rows } = await tx.query<{ id: string }>(
    `INSERT INTO fulfilment_tasks (workspace_id, ticket_id, title, assignee_id, due_on, position)
     VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(max(position), 0) + 1 FROM fulfilment_tasks WHERE ticket_id = $2))
     RETURNING id`,
    [actor.workspaceId, ticketId, input.title, input.assigneeId ?? null, input.dueOn ?? null],
  );
  await recordEvent(tx, actor.workspaceId, ticketId, "task.added", { type: "staff", id: actor.membershipId });
  return { id: rows[0]!.id };
}

export async function updateTask(tx: Tx, actor: Actor, taskId: string, input: TaskInput): Promise<void> {
  // A task of a request this person cannot see does not exist for them.
  const found = await tx.query<{ ticket_id: string }>("SELECT ticket_id FROM fulfilment_tasks WHERE id = $1 FOR UPDATE", [taskId]);
  const task = found.rows[0];
  if (!task) throw notFound("Task");
  if (input.title !== undefined) await tx.query("UPDATE fulfilment_tasks SET title = $2 WHERE id = $1", [taskId, input.title]);
  if (input.assigneeId !== undefined) {
    await checkAssignee(tx, task.ticket_id, input.assigneeId);
    await tx.query("UPDATE fulfilment_tasks SET assignee_id = $2 WHERE id = $1", [taskId, input.assigneeId]);
  }
  if (input.dueOn !== undefined) await tx.query("UPDATE fulfilment_tasks SET due_on = $2 WHERE id = $1", [taskId, input.dueOn]);
  if (input.done !== undefined) {
    await tx.query(
      `UPDATE fulfilment_tasks
          SET done_at = CASE WHEN $2::boolean THEN COALESCE(done_at, now()) ELSE NULL END,
              done_by_membership_id = CASE WHEN $2::boolean THEN $3::uuid ELSE NULL END
        WHERE id = $1`,
      [taskId, input.done, actor.membershipId],
    );
  }
  await recordEvent(tx, actor.workspaceId, task.ticket_id, input.done ? "task.done" : "task.updated", { type: "staff", id: actor.membershipId });
}

export async function removeTask(tx: Tx, actor: Actor, taskId: string): Promise<void> {
  const removed = await tx.query<{ ticket_id: string }>("DELETE FROM fulfilment_tasks WHERE id = $1 RETURNING ticket_id", [taskId]);
  if (!removed.rows[0]) throw notFound("Task");
  await recordEvent(tx, actor.workspaceId, removed.rows[0].ticket_id, "task.removed", { type: "staff", id: actor.membershipId });
}
