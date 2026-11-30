import type { FastifyReply, FastifyRequest } from "fastify";
import { DomainError } from "./errors.ts";

// What a person may do, as a list of named permissions. Every route that
// changes something, or shows something not everyone should see, names the
// permission it needs here instead of asking "is this an administrator?".
//
// Not on this list, and so never grantable: managing people and managing
// roles. Those stay with administrators, so a role cannot be used to give
// oneself more than one was given.

export const PERMISSIONS = [
  // Everyday work. An agent has these unless a custom role says otherwise.
  { id: "requests.work", group: "Everyday work", label: "Work on requests", detail: "Reply, add notes, assign, resolve, redact a message and use AI. Without it a person can read requests and nothing more." },
  { id: "knowledge.write", group: "Everyday work", label: "Write articles", detail: "Write, publish and unpublish knowledge base articles." },
  { id: "incidents.manage", group: "Everyday work", label: "Manage incidents and alerts", detail: "Open incidents, link requests to them and post updates. Acknowledge, take and close alerts." },
  { id: "customers.manage", group: "Everyday work", label: "Manage organizations", detail: "Add and edit customer organizations and say who belongs to them." },
  { id: "reports.view", group: "Everyday work", label: "See reports", detail: "Open the Reports page for the desks they work." },
  // The workspace. Only administrators have these unless a custom role grants them.
  { id: "settings.manage", group: "The workspace", label: "Manage desk settings", detail: "Queues, services and employees, service targets, automation, fields, branding and AI." },
  { id: "developer.manage", group: "The workspace", label: "Manage integrations", detail: "Applications, API keys and signing secrets, verified context and webhooks. Connected apps, their alert rules, and Slack." },
  { id: "billing.manage", group: "The workspace", label: "Manage billing", detail: "See usage, choose and change the plan." },
  { id: "data.manage", group: "The workspace", label: "Erase and export data", detail: "Erase a customer, delete articles and organizations, export the workspace's data and set retention." },
  { id: "audit.view", group: "The workspace", label: "Read the audit log", detail: "Read and download the record of who changed what." },
] as const;

export type Permission = (typeof PERMISSIONS)[number]["id"];
const KNOWN = new Set<string>(PERMISSIONS.map((permission) => permission.id));
export const ALL_PERMISSIONS: Permission[] = PERMISSIONS.map((permission) => permission.id);
/** What an agent with no custom role may do. */
export const AGENT_PERMISSIONS: Permission[] = ["requests.work", "knowledge.write", "incidents.manage", "customers.manage", "reports.view"];

/** Keeps the names this version of the application knows, without repeats. */
export const knownPermissions = (names: readonly string[]): Permission[] => [...new Set(names.filter((name) => KNOWN.has(name)))] as Permission[];

/** The permissions a membership carries: all of them for an administrator, a custom role's own for an agent who has one. */
export function permissionsFor(role: "admin" | "agent", custom: readonly string[] | null): Permission[] {
  if (role === "admin") return ALL_PERMISSIONS;
  return custom === null ? AGENT_PERMISSIONS : knownPermissions(custom);
}

/** Guards a route. Use after requireStaff. */
export function requirePermission(permission: Permission) {
  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    if (!request.staff?.permissions.includes(permission)) {
      throw new DomainError(403, "permission_required", "Your role does not allow this. Ask a workspace administrator.");
    }
  };
}

/** For the two things no role can grant: people and roles. */
export async function requireAdministrator(request: FastifyRequest, _reply: FastifyReply): Promise<void> {
  if (request.staff?.role !== "admin") {
    throw new DomainError(403, "admin_required", "Only a workspace administrator can do this.");
  }
}
