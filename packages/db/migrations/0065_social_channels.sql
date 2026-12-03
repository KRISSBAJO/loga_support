-- Facebook Messenger, Instagram and Telegram with customers.
--
-- Messenger and Instagram come through the company's own Facebook Page (and
-- the Instagram professional account linked to it) in its own Meta app: the
-- page ID, a page access token and the app secret, kept encrypted. Meta posts
-- each message to /v1/meta/<workspace>/webhook, signed with the app secret.
--
-- Telegram comes through the company's own bot: its token, kept encrypted.
-- We register /v1/telegram/<workspace>/webhook with Telegram ourselves, with
-- a secret Telegram sends back on every update.
--
-- Messenger, Instagram and Telegram know a customer by an ID of their own
-- (page-scoped, or the Telegram user), not by a phone number or an email. A
-- customer's IDs on these channels are kept in channel_identities, so a merge
-- (0063) carries them along and later messages reach the one customer.

CREATE TABLE meta_page_connections (
  workspace_id               uuid PRIMARY KEY REFERENCES workspaces (id),
  page_id                    text NOT NULL CHECK (page_id ~ '^[0-9]{5,30}$'),
  page_name                  text,
  -- The Instagram professional account linked to the page, when there is one.
  instagram_id               text CHECK (instagram_id IS NULL OR instagram_id ~ '^[0-9]{5,30}$'),
  instagram_username         text,
  messenger_enabled          boolean NOT NULL DEFAULT true,
  instagram_enabled          boolean NOT NULL DEFAULT true,
  access_token_ciphertext    text NOT NULL,
  app_secret_ciphertext      text NOT NULL,
  verify_token               text NOT NULL,
  application_id             uuid NOT NULL,
  connected_by               uuid,
  connected_at               timestamptz NOT NULL DEFAULT now(),
  last_inbound_at            timestamptz,
  last_ok_at                 timestamptz,
  last_error                 text,
  last_error_at              timestamptz,
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);

CREATE TABLE telegram_connections (
  workspace_id               uuid PRIMARY KEY REFERENCES workspaces (id),
  bot_id                     text NOT NULL,
  bot_username               text NOT NULL,
  token_ciphertext           text NOT NULL,
  -- Telegram sends this back in a header on every update.
  secret_token               text NOT NULL,
  application_id             uuid NOT NULL,
  connected_by               uuid,
  connected_at               timestamptz NOT NULL DEFAULT now(),
  last_inbound_at            timestamptz,
  last_ok_at                 timestamptz,
  last_error                 text,
  last_error_at              timestamptz,
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);

-- Who a customer is on Messenger, Instagram and Telegram.
CREATE TABLE channel_identities (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  contact_id    uuid NOT NULL,
  channel       text NOT NULL CHECK (channel IN ('messenger', 'instagram', 'telegram')),
  external_id   text NOT NULL CHECK (char_length(external_id) BETWEEN 1 AND 100),
  -- As the channel shows them: an Instagram or Telegram username.
  handle        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, channel, external_id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id)
);
CREATE INDEX channel_identities_contact_idx ON channel_identities (workspace_id, contact_id);

-- Every message in or out on these channels, by the channel's own ID, as for WhatsApp.
CREATE TABLE social_messages (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id         uuid NOT NULL REFERENCES workspaces (id),
  channel              text NOT NULL CHECK (channel IN ('messenger', 'instagram', 'telegram')),
  external_message_id  text NOT NULL CHECK (char_length(external_message_id) BETWEEN 1 AND 300),
  direction            text NOT NULL CHECK (direction IN ('in', 'out')),
  contact_id           uuid NOT NULL,
  ticket_id            uuid,
  message_id           uuid,
  notification_id      uuid,
  status               text NOT NULL CHECK (status IN ('received', 'sent', 'failed')),
  error                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, channel, external_message_id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);
CREATE INDEX social_messages_ticket_idx ON social_messages (workspace_id, ticket_id, created_at DESC);
CREATE INDEX social_messages_contact_in_idx ON social_messages (workspace_id, contact_id, channel, created_at DESC) WHERE direction = 'in';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['meta_page_connections', 'telegram_connections', 'channel_identities', 'social_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON meta_page_connections, telegram_connections, channel_identities TO logaxp_app;
GRANT SELECT, INSERT, UPDATE ON social_messages TO logaxp_app;

-- A request may also be answered on Messenger, Instagram or Telegram.
ALTER TABLE tickets DROP CONSTRAINT tickets_reply_by_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_reply_by_check CHECK (reply_by IN ('email', 'whatsapp', 'messenger', 'instagram', 'telegram'));
