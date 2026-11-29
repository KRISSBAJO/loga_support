import { paystackCharge, withWorkspace, type BillingConfig, type Fetch, type Pool } from "@logaxp/db";

/** After this many declined renewals in a row the plan ends. One attempt is made a day. */
export const MAX_FAILED_CHARGES = 3;

interface Due {
  seats: number;
  email: string | null;
  authorization: string | null;
  cancel: boolean;
  failed: number;
}

/**
 * Paystack has no per-seat subscriptions, so this is the renewal: once a
 * workspace's paid month is up, its saved card is charged for the seats it has
 * now. A plan that was cancelled simply ends. A declined card is tried again
 * the next day, and the plan ends after three declines.
 */
export async function renewPaystackAccounts(pool: Pool, config: BillingConfig, fetchImpl: Fetch): Promise<{ renewed: number; declined: number; ended: number }> {
  const totals = { renewed: 0, declined: 0, ended: 0 };
  if (!config.paystackSecretKey) return totals;
  const workspaces = await pool.query<{ id: string }>("SELECT list_workspace_ids() AS id");

  for (const { id } of workspaces.rows) {
    const due = await withWorkspace(pool, id, async (tx) => {
      const { rows } = await tx.query<Due>(
        `SELECT (SELECT count(*)::int FROM staff_memberships WHERE deactivated_at IS NULL) AS seats,
                billing_email AS email, paystack_authorization AS authorization,
                cancel_at_period_end AS cancel, failed_charges AS failed
           FROM billing_accounts
          WHERE provider = 'paystack' AND status IN ('active', 'past_due')
            AND current_period_end <= now()
            AND (last_charge_attempt_at IS NULL OR last_charge_attempt_at < now() - interval '23 hours')`,
      );
      return rows[0];
    });
    if (!due) continue;

    // Nothing to charge, or nothing to charge it to: the plan ends here.
    if (due.cancel || !due.authorization || !due.email || due.seats === 0) {
      await withWorkspace(pool, id, (tx) => tx.query("UPDATE billing_accounts SET status = 'cancelled', updated_at = now()"));
      totals.ended++;
      continue;
    }

    const charge = await paystackCharge(config, fetchImpl, {
      workspaceId: id,
      email: due.email,
      authorization: due.authorization,
      amount: due.seats * config.prices.NGN,
    });
    if (charge.paid) {
      await withWorkspace(pool, id, (tx) =>
        tx.query(
          `UPDATE billing_accounts
              SET status = 'active', seats = $1, unit_amount = $2, failed_charges = 0, last_charge_attempt_at = now(),
                  current_period_end = GREATEST(current_period_end, now() - interval '3 days') + interval '1 month', updated_at = now()`,
          [due.seats, config.prices.NGN],
        ),
      );
      totals.renewed++;
    } else {
      const ended = due.failed + 1 >= MAX_FAILED_CHARGES;
      await withWorkspace(pool, id, (tx) =>
        tx.query(
          "UPDATE billing_accounts SET status = $1, failed_charges = failed_charges + 1, last_charge_attempt_at = now(), updated_at = now()",
          [ended ? "cancelled" : "past_due"],
        ),
      );
      if (ended) totals.ended++;
      else totals.declined++;
    }
  }
  return totals;
}
