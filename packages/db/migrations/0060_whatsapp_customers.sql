-- WhatsApp with customers.
--
-- A workspace connects its own WhatsApp Business number (Meta's Cloud API):
-- the phone number ID, an access token and the Meta app's secret, kept
-- encrypted. Meta posts each customer message to
-- /v1/whatsapp/<workspace>/webhook, signed with that app secret.
--
-- A customer is known by their WhatsApp number: a message from a number not
-- seen before makes a contact with that number and the name WhatsApp gives.
-- A message joins the customer's latest WhatsApp request while it can still
-- be answered, and starts a new request otherwise. Replies from the desk (a
-- person, the AI agent, an automation) go back on WhatsApp: as a plain
-- message within 24 hours of the customer's last message, and after that
-- only as the approved template the workspace names, as WhatsApp requires.

ALTER TABLE contacts ADD COLUMN phone text CHECK (phone IS NULL OR phone ~ '^[0-9]{6,15}$');
CREATE UNIQUE INDEX contacts_phone_idx ON contacts (workspace_id, phone) WHERE phone IS NOT NULL;

CREATE TABLE whatsapp_connections (
  workspace_id               uuid PRIMARY KEY REFERENCES workspaces (id),
  phone_number_id            text NOT NULL CHECK (phone_number_id ~ '^[0-9]{5,30}$'),
  display_phone              text,
  verified_name              text,
  access_token_ciphertext    text NOT NULL,
  app_secret_ciphertext      text NOT NULL,
  -- Meta asks for this once, when the webhook address is entered there.
  verify_token               text NOT NULL,
  -- New requests from WhatsApp are filed under this application.
  application_id             uuid NOT NULL,
  -- The approved message template for replies sent more than 24 hours after
  -- the customer last wrote. Its one variable receives the reply.
  template_name              text CHECK (template_name IS NULL OR (char_length(template_name) <= 512 AND template_name ~ '^[a-z0-9_]+$')),
  template_language          text NOT NULL DEFAULT 'en' CHECK (template_language ~ '^[a-z]{2,3}(_[A-Z]{2})?$'),
  connected_by               uuid,
  connected_at               timestamptz NOT NULL DEFAULT now(),
  last_inbound_at            timestamptz,
  last_ok_at                 timestamptz,
  last_error                 text,
  last_error_at              timestamptz,
  FOREIGN KEY (workspace_id, application_id) REFERENCES applications (workspace_id, id)
);

-- Every WhatsApp message in or out, by WhatsApp's own ID: a message Meta
-- sends twice is taken once, and the delivery reports find their reply.
-- Nothing a customer wrote is kept here; that is in messages.
CREATE TABLE whatsapp_messages (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspaces (id),
  wa_message_id    text NOT NULL CHECK (char_length(wa_message_id) BETWEEN 1 AND 200),
  direction        text NOT NULL CHECK (direction IN ('in', 'out')),
  contact_id       uuid NOT NULL,
  ticket_id        uuid,
  message_id       uuid,
  notification_id  uuid,
  -- How it went out: as a plain message, or as the template.
  kind             text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'template')),
  status           text NOT NULL CHECK (status IN ('received', 'sent', 'delivered', 'read', 'failed')),
  error            text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, wa_message_id),
  FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id)
);
CREATE INDEX whatsapp_messages_contact_in_idx ON whatsapp_messages (workspace_id, contact_id, created_at DESC) WHERE direction = 'in';
CREATE INDEX whatsapp_messages_ticket_idx ON whatsapp_messages (workspace_id, ticket_id, created_at DESC);

ALTER TABLE whatsapp_connections ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON whatsapp_connections
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE whatsapp_connections FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON whatsapp_connections TO logaxp_app;

ALTER TABLE whatsapp_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON whatsapp_messages
  USING (workspace_id = current_workspace_id()) WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE whatsapp_messages FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON whatsapp_messages TO logaxp_app;
