-- Release 2, second part: attachments and reply by email.
-- See BUILD_SPEC.md sections 9 and 10.

-- ---------------------------------------------------------------------------
-- Attachments
-- ---------------------------------------------------------------------------

-- A file is uploaded first, then linked to the message it is sent with. Until
-- it is linked, only the person who uploaded it can refer to it. The bytes
-- live in the object store under storage_key, never in the database.
-- Nothing is downloadable until scan_status is 'clean'.
CREATE TABLE attachments (
  id                         uuid PRIMARY KEY,
  workspace_id               uuid NOT NULL REFERENCES workspaces (id),
  ticket_id                  uuid,
  message_id                 uuid,
  uploaded_by_contact_id     uuid,
  uploaded_by_membership_id  uuid,
  filename                   text NOT NULL CHECK (length(filename) BETWEEN 1 AND 160),
  -- Detected from the file's content, never taken from the upload's headers.
  content_type               text NOT NULL,
  size_bytes                 integer NOT NULL CHECK (size_bytes > 0),
  sha256                     text NOT NULL,
  storage_key                text NOT NULL UNIQUE,
  scan_status                text NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'quarantined')),
  created_at                 timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, message_id) REFERENCES messages (workspace_id, id),
  FOREIGN KEY (workspace_id, uploaded_by_contact_id) REFERENCES contacts (workspace_id, id),
  FOREIGN KEY (workspace_id, uploaded_by_membership_id) REFERENCES staff_memberships (workspace_id, id),
  CHECK ((uploaded_by_contact_id IS NULL) <> (uploaded_by_membership_id IS NULL)),
  CHECK ((message_id IS NULL) = (ticket_id IS NULL))
);

CREATE INDEX attachments_ticket_idx ON attachments (workspace_id, ticket_id) WHERE ticket_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- Reply by email
-- ---------------------------------------------------------------------------

-- Each ticket has an unguessable token. Its reply address is
-- <workspace slug>+<token>@<inbound domain>: the slug finds the workspace,
-- then the token is looked up inside it under row-level security.
ALTER TABLE tickets
  ADD COLUMN reply_token text NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');
ALTER TABLE tickets ADD UNIQUE (workspace_id, reply_token);

-- Every inbound email that reached a real ticket, kept as received. The
-- message shown on the ticket has quoted text and signatures stripped; this
-- row holds the original. Erasure and redaction clear it.
CREATE TABLE inbound_emails (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspaces (id),
  ticket_id            uuid NOT NULL,
  message_id           uuid,
  -- The email's own Message-ID header. A second delivery of the same email is ignored.
  provider_message_id  text NOT NULL CHECK (length(provider_message_id) BETWEEN 1 AND 998),
  from_address         citext NOT NULL,
  subject              text,
  body_text            text,
  outcome              text NOT NULL CHECK (outcome IN ('processing', 'accepted', 'rejected', 'auto_reply')),
  reason               text,
  received_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  UNIQUE (workspace_id, provider_message_id),
  FOREIGN KEY (workspace_id, ticket_id) REFERENCES tickets (workspace_id, id),
  FOREIGN KEY (workspace_id, message_id) REFERENCES messages (workspace_id, id)
);

CREATE INDEX inbound_emails_ticket_idx ON inbound_emails (workspace_id, ticket_id);

-- Set when an email to this address bounced or was reported as spam. No
-- further email is sent to it until the address changes.
ALTER TABLE contacts
  ADD COLUMN email_undeliverable_at timestamptz,
  ADD COLUMN email_undeliverable_reason text;

-- ---------------------------------------------------------------------------
-- Row-level security and grants
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['attachments', 'inbound_emails'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (workspace_id = current_workspace_id())
         WITH CHECK (workspace_id = current_workspace_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO logaxp_app', t);
  END LOOP;
END $$;
