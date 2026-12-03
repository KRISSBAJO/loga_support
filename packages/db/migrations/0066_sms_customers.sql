-- SMS with customers.
--
-- A workspace connects its own Twilio number that can receive texts: the
-- account SID, the auth token (kept encrypted) and the number. We point the
-- number's incoming-message address at /v1/sms/<workspace>/inbound ourselves;
-- Twilio signs each request with the auth token.
--
-- A customer who texts is known by their phone number, the same as on
-- WhatsApp (contacts.phone), so someone who texts and uses WhatsApp from one
-- number is one customer. Texts are kept in social_messages with the other
-- chat channels. A text can be sent at any time.

CREATE TABLE sms_connections (
  workspace_id            uuid PRIMARY KEY REFERENCES workspaces (id),
  provider                text NOT NULL DEFAULT 'twilio' CHECK (provider IN ('twilio')),
  account_sid             text NOT NULL CHECK (account_sid ~ '^AC[0-9a-f]{32}$'),
  auth_token_ciphertext   text NOT NULL,
  -- The number customers text, digits with the country code first.
  phone_number            text NOT NULL CHECK (phone_number ~ '^[0-9]{6,15}$'),
  phone_sid               text,
  application_id          uuid NOT NULL,
  connected_by            uuid,
  connected_at            timestamptz NOT NULL DEFAULT now(),
  last_inbound_at         timestamptz,
  last_ok_at              timestamptz,
  last_error              text,
  last_error_at           timestamptz,
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);
ALTER TABLE sms_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sms_connections USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE sms_connections FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON sms_connections TO logaxp_app;

ALTER TABLE social_messages DROP CONSTRAINT social_messages_channel_check;
ALTER TABLE social_messages ADD CONSTRAINT social_messages_channel_check CHECK (channel IN ('messenger', 'instagram', 'telegram', 'sms'));

ALTER TABLE tickets DROP CONSTRAINT tickets_reply_by_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_reply_by_check CHECK (reply_by IN ('email', 'whatsapp', 'messenger', 'instagram', 'telegram', 'sms'));
