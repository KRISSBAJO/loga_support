-- Release 3: billing. Every workspace starts on a free trial. When an
-- administrator chooses to pay they say where the company is based: Nigeria is
-- charged through Paystack in naira, everywhere else through Stripe in dollars.
-- Card details never reach this database: only the providers' own references.

CREATE TABLE billing_accounts (
  workspace_id               uuid PRIMARY KEY REFERENCES workspaces (id),
  trial_ends_at              timestamptz NOT NULL,
  status                     text NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  -- Where the company said it is based, as ISO 3166-1 alpha-2. Fixed once it pays.
  country                    text CHECK (country ~ '^[A-Z]{2}$'),
  provider                   text CHECK (provider IN ('stripe', 'paystack')),
  currency                   text CHECK (currency IN ('USD', 'NGN')),
  -- Seats paid for, and the price of one for a month in the currency's smallest unit.
  seats                      integer CHECK (seats > 0),
  unit_amount                integer CHECK (unit_amount > 0),
  billing_email              text,
  provider_customer_id       text,
  provider_subscription_id   text,
  -- Paystack only: the token for charging the saved card again. Useless without the platform's own key.
  paystack_authorization     text,
  current_period_end         timestamptz,
  cancel_at_period_end       boolean NOT NULL DEFAULT false,
  failed_charges             integer NOT NULL DEFAULT 0,
  last_charge_attempt_at     timestamptz,
  updated_at                 timestamptz NOT NULL DEFAULT now()
);

-- A provider's webhook names a subscription before the workspace is known, so
-- the lookup below reads this table as its owner. The application role is
-- still confined to its own workspace's row.
ALTER TABLE billing_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON billing_accounts
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
GRANT SELECT, INSERT, UPDATE ON billing_accounts TO logaxp_app;

CREATE FUNCTION billing_workspace_for(p_provider text, p_subscription_id text, p_customer_id text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT b.workspace_id
    FROM billing_accounts b
   WHERE b.provider = p_provider
     AND ((p_subscription_id IS NOT NULL AND b.provider_subscription_id = p_subscription_id)
       OR (p_customer_id IS NOT NULL AND b.provider_customer_id = p_customer_id))
   LIMIT 1
$$;

REVOKE ALL ON FUNCTION billing_workspace_for(text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION billing_workspace_for(text, text, text) TO logaxp_app;

-- Every provider event that was accepted, so one delivered twice is applied once.
-- Holds identifiers only.
CREATE TABLE billing_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider     text NOT NULL CHECK (provider IN ('stripe', 'paystack')),
  event_id     text NOT NULL,
  type         text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, event_id)
);

GRANT SELECT, INSERT ON billing_events TO logaxp_app;

-- Workspaces that already exist begin their trial now.
INSERT INTO billing_accounts (workspace_id, trial_ends_at)
SELECT id, now() + interval '14 days' FROM workspaces
ON CONFLICT DO NOTHING;
