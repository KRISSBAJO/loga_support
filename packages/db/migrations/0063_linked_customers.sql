-- One customer across channels.
--
-- The same person may reach a workspace by email, the help center, the
-- widget, its own apps and WhatsApp, and each may have made a separate
-- customer. Someone on the team can give a customer their other email address
-- or WhatsApp number, and merge two customers who are the same person: all
-- requests, messages, files, ratings and sign-ins move to the one kept, and
-- the other stays only as a pointer to it, with no address of its own.

ALTER TABLE contacts
  ADD COLUMN merged_into_id uuid,
  ADD COLUMN merged_at      timestamptz,
  ADD CONSTRAINT contacts_merged_into_fk FOREIGN KEY (workspace_id, merged_into_id) REFERENCES contacts (workspace_id, id),
  ADD CONSTRAINT contacts_merged_check CHECK ((merged_into_id IS NULL) = (merged_at IS NULL) AND merged_into_id IS DISTINCT FROM id);

-- Finding the other customers with the same email address.
CREATE INDEX contacts_linkable_email_idx ON contacts (workspace_id, email) WHERE email IS NOT NULL AND merged_into_id IS NULL;
