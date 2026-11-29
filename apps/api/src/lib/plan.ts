import type { Tx } from "@logaxp/db";

// Where a workspace stands with its plan, and what that lets its team do.
//
// The rule, in one place:
//   * On trial, paid up, or with a payment being retried: everything works.
//     A declined card is not a reason to stop a team answering its customers.
//   * Trial over with no plan, or plan ended: the desk is paused. The team can
//     still sign in and read everything, an administrator can still choose a
//     plan, export the data and remove people, and customers can still write
//     in and read their replies. Nothing is deleted. What stops is the team's
//     own work: replying, notes, assigning, resolving, AI, and settings.

/** "cancelling" is paid up but will not renew; "trial_ended" and "cancelled" have nothing paid for. */
export type BillingState = "trialing" | "trial_ended" | "active" | "cancelling" | "past_due" | "cancelled";

export interface PlanRow {
  status: "trialing" | "active" | "past_due" | "cancelled";
  trial_ends_at: Date;
  cancel_at_period_end: boolean;
}

export function stateOf(row: PlanRow, now = new Date()): BillingState {
  if (row.status === "active") return row.cancel_at_period_end ? "cancelling" : "active";
  if (row.status === "trialing") return row.trial_ends_at > now ? "trialing" : "trial_ended";
  return row.status;
}

/** True when the desk is paused for want of a plan. */
export const isPaused = (state: BillingState) => state === "trial_ended" || state === "cancelled";

/** Whether the workspace this transaction is scoped to is paused. A workspace with no billing record yet is not. */
export async function workspacePaused(tx: Tx): Promise<boolean> {
  const { rows } = await tx.query<PlanRow>("SELECT status, trial_ends_at, cancel_at_period_end FROM billing_accounts");
  return rows[0] ? isPaused(stateOf(rows[0])) : false;
}

/**
 * Changes a paused workspace may still make, by route. Everything about
 * getting un-paused or leaving with the data stays open; so does shrinking the
 * team, since seats are what is paid for.
 */
export const OPEN_WHEN_PAUSED = new Set([
  "/v1/admin/billing/checkout",
  "/v1/admin/billing/confirm",
  "/v1/admin/billing/portal",
  "/v1/admin/billing/cancel",
  "/v1/admin/exports",
  "/v1/admin/members/:id",
  "/v1/admin/invitations/:id",
  "/v1/agent/tickets/:id/presence",
  "/v1/staff/preferences",
]);
