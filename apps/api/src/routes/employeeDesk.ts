import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withWorkspace, type Pool } from "@logaxp/db";
import type { Config } from "../config.ts";
import { requireStaff } from "../lib/auth.ts";
import { requirePermission } from "../lib/permissions.ts";
import { DomainError, notFound } from "../lib/errors.ts";
import { requireCustomer, requirePortal, type CustomerContext } from "../lib/portalAuth.ts";
import {
  addTask,
  decideApproval,
  employeeDeskOverview,
  enableEmployeeDesk,
  FIELD_KINDS,
  listApprovals,
  listCatalog,
  removeTask,
  requestProgress,
  saveEmployee,
  importEmployees,
  MAX_IMPORT_ROWS,
  delegation,
  setDelegation,
  saveService,
  submitServiceRequest,
  updateTask,
} from "../services/employeeDesk.ts";

// Employee Support. Three audiences, three sets of routes:
//   administrators set the desk up (services, employees);
//   the staff of a service work its requests (tasks);
//   employees ask, and managers decide, in the employee portal.

const idParams = z.object({ id: z.uuid() });
const referenceParams = z.object({ reference: z.string().regex(/^[A-Z]{2,5}-[0-9A-Z]{4,10}$/) });

const serviceBody = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(300).nullable().optional(),
  kind: z.enum(["service", "problem"]).optional(),
  fields: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(120),
        type: z.enum(FIELD_KINDS),
        required: z.boolean().optional(),
        options: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
      }),
    )
    .max(20)
    .optional(),
  queue_id: z.uuid().nullable().optional(),
  requires_approval: z.boolean().optional(),
  confidential: z.boolean().optional(),
  default_approver_id: z.uuid().nullable().optional(),
  tasks: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  staff_ids: z.array(z.uuid()).max(200).optional(),
  archived: z.boolean().optional(),
});

const employeeBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  email: z.email().max(254).optional(),
  department: z.string().trim().max(80).nullable().optional(),
  manager_id: z.uuid().nullable().optional(),
  active: z.boolean().optional(),
});

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const importBody = z.object({
  rows: z
    .array(
      z.object({
        name: z.string().max(300),
        email: z.string().max(400),
        department: z.string().max(300).nullable().optional(),
        manager_email: z.string().max(400).nullable().optional(),
      }),
    )
    .min(1)
    .max(MAX_IMPORT_ROWS),
});
// Hand approvals to a colleague until a day, or (delegate_id null) take them back.
const delegationBody = z.object({ delegate_id: z.uuid().nullable(), until: date.nullable().optional() });
const newTaskBody = z.object({
  title: z.string().trim().min(1).max(200),
  assignee_id: z.uuid().nullable().optional(),
  due_on: date.nullable().optional(),
});
const taskBody = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  assignee_id: z.uuid().nullable().optional(),
  due_on: date.nullable().optional(),
  done: z.boolean().optional(),
});

const serviceRequestBody = z.object({
  service_id: z.uuid(),
  values: z.record(z.string().max(60), z.union([z.string().max(5_000), z.boolean(), z.null()])),
  attachment_ids: z.array(z.uuid()).max(5).optional(),
});
const decisionBody = z.object({
  decision: z.enum(["approved", "declined"]),
  note: z.string().trim().max(500).optional(),
});

/** These routes exist only on the employee portal. On the customer help center they are not there at all. */
async function requireEmployee(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (!request.customer?.employeeId) throw notFound("Page");
}

export function registerEmployeeDeskApi(app: FastifyInstance, pool: Pool, config: Config): void {
  const staff = requireStaff(pool, config);
  const workOnly = { preHandler: [staff, requirePermission("requests.work")] };
  const adminOnly = { preHandler: [staff, requirePermission("settings.manage")] };
  const staffOnly = { preHandler: staff };
  const portal = requirePortal(pool, config);
  const employeeOnly = { preHandler: [portal, requireCustomer(pool), requireEmployee] };

  const actorOf = (request: FastifyRequest) => ({
    workspaceId: request.staff!.workspaceId,
    membershipId: request.staff!.membershipId,
  });
  // Setting the desk up is done by an administrator from wherever they are, so
  // it is not confined to the desk they happen to be working in. It reads and
  // writes services, employees and access: never a request or its conversation.
  const setup = <T>(request: FastifyRequest, work: Parameters<typeof withWorkspace<T>>[2]) =>
    withWorkspace(pool, request.staff!.workspaceId, work, { unscoped: true });
  const employeeOf = (request: FastifyRequest) => request.customer as CustomerContext & { employeeId: string };

  // --- Administrators ---------------------------------------------------------

  app.get("/v1/admin/employee-desk", adminOnly, async (request) => {
    const overview = await setup(request, (tx) => employeeDeskOverview(tx));
    return { ...overview, portal_url: `${config.portalScheme}://${overview.slug}.${config.employeePortalBaseDomain}` };
  });

  app.post("/v1/admin/employee-desk/enable", adminOnly, async (request, reply) => {
    await setup(request, (tx) => enableEmployeeDesk(tx, actorOf(request)));
    return reply.code(204).send();
  });

  const serviceInput = (body: z.infer<typeof serviceBody>) => ({
    name: body.name,
    description: body.description,
    kind: body.kind,
    fields: body.fields,
    teamId: body.queue_id,
    requiresApproval: body.requires_approval,
    confidential: body.confidential,
    defaultApproverId: body.default_approver_id,
    taskTemplates: body.tasks,
    staffIds: body.staff_ids,
    archived: body.archived,
  });

  app.post("/v1/admin/services", adminOnly, async (request, reply) => {
    const body = serviceBody.parse(request.body);
    const created = await setup(request, (tx) => saveService(tx, actorOf(request), null, serviceInput(body)));
    return reply.code(201).send(created);
  });

  app.patch("/v1/admin/services/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = serviceBody.parse(request.body);
    await setup(request, (tx) => saveService(tx, actorOf(request), id, serviceInput(body)));
    return reply.code(204).send();
  });

  const employeeInput = (body: z.infer<typeof employeeBody>) => ({
    name: body.name,
    email: body.email,
    department: body.department,
    managerId: body.manager_id,
    active: body.active,
  });

  app.post("/v1/admin/employees", adminOnly, async (request, reply) => {
    const body = employeeBody.parse(request.body);
    const created = await setup(request, (tx) => saveEmployee(tx, actorOf(request), null, employeeInput(body)));
    return reply.code(201).send(created);
  });

  /** A file's worth of employees at once. All of it, or none of it with the reasons. */
  app.post("/v1/admin/employees/import", { ...adminOnly, bodyLimit: 8 * 1024 * 1024 }, async (request) => {
    const body = importBody.parse(request.body);
    return setup(request, (tx) =>
      importEmployees(
        tx,
        actorOf(request),
        body.rows.map((row) => ({ name: row.name, email: row.email, department: row.department, managerEmail: row.manager_email })),
      ),
    );
  });

  /** An administrator hands someone's approvals to a colleague for them, or takes them back. */
  app.put("/v1/admin/employees/:id/delegation", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = delegationBody.parse(request.body);
    await setup(request, (tx) => setDelegation(tx, request.staff!.workspaceId, id, { delegateId: body.delegate_id, until: body.until ?? null }));
    return reply.code(204).send();
  });

  app.patch("/v1/admin/employees/:id", adminOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = employeeBody.parse(request.body);
    await setup(request, (tx) => saveEmployee(tx, actorOf(request), id, employeeInput(body)));
    return reply.code(204).send();
  });

  // --- The staff of a service: carrying a request out -------------------------
  // Confined to the desk and the person, like every other agent route: a task
  // of a request they cannot see is simply not found.

  app.post("/v1/agent/tickets/:id/tasks", workOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = newTaskBody.parse(request.body);
    const created = await withWorkspace(pool, request.staff!.workspaceId, (tx) =>
      addTask(tx, actorOf(request), id, { title: body.title, assigneeId: body.assignee_id, dueOn: body.due_on }),
    );
    return reply.code(201).send(created);
  });

  app.patch("/v1/agent/tasks/:id", workOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = taskBody.parse(request.body);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) =>
      updateTask(tx, actorOf(request), id, { title: body.title, assigneeId: body.assignee_id, dueOn: body.due_on, done: body.done }),
    );
    return reply.code(204).send();
  });

  app.delete("/v1/agent/tasks/:id", workOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    await withWorkspace(pool, request.staff!.workspaceId, (tx) => removeTask(tx, actorOf(request), id));
    return reply.code(204).send();
  });

  // --- The employee portal ----------------------------------------------------

  app.get("/v1/portal/services", employeeOnly, async (request) => ({
    services: await withWorkspace(pool, request.customer!.workspaceId, (tx) => listCatalog(tx)),
  }));

  app.post("/v1/portal/service-requests", employeeOnly, async (request, reply) => {
    const body = serviceRequestBody.parse(request.body);
    const created = await withWorkspace(pool, request.customer!.workspaceId, (tx) =>
      submitServiceRequest(tx, employeeOf(request), { serviceId: body.service_id, values: body.values, attachmentIds: body.attachment_ids }),
    );
    return reply.code(201).send(created);
  });

  app.get("/v1/portal/requests/:reference/progress", employeeOnly, async (request) => {
    const { reference } = referenceParams.parse(request.params);
    return withWorkspace(pool, request.customer!.workspaceId, (tx) => requestProgress(tx, request.customer!, reference));
  });

  app.get("/v1/portal/approvals", employeeOnly, async (request) => ({
    approvals: await withWorkspace(pool, request.customer!.workspaceId, (tx) => listApprovals(tx, request.customer!.employeeId!)),
  }));

  /** Where my approvals go while I am away. */
  app.get("/v1/portal/delegation", employeeOnly, async (request) =>
    withWorkspace(pool, request.customer!.workspaceId, (tx) => delegation(tx, request.customer!.employeeId!)),
  );

  app.put("/v1/portal/delegation", employeeOnly, async (request) => {
    const body = delegationBody.parse(request.body);
    const employee = employeeOf(request);
    return withWorkspace(pool, employee.workspaceId, async (tx) => {
      await setDelegation(tx, employee.workspaceId, employee.employeeId, { delegateId: body.delegate_id, until: body.until ?? null });
      return delegation(tx, employee.employeeId);
    });
  });

  app.post("/v1/portal/approvals/:id/decision", employeeOnly, async (request, reply) => {
    const { id } = idParams.parse(request.params);
    const body = decisionBody.parse(request.body);
    await withWorkspace(pool, request.customer!.workspaceId, (tx) =>
      decideApproval(tx, employeeOf(request), id, body.decision, body.note || null),
    );
    return reply.code(204).send();
  });
}
