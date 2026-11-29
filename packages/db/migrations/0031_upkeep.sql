-- Three small pieces of upkeep.

-- 1. A proven custom domain is looked at again every day. The record that
--    showed it was theirs is sometimes tidied away by whoever manages the
--    DNS, so a domain is not dropped the first time it is missing: this says
--    since when, and the domain stops serving after three days of it.
ALTER TABLE custom_domains ADD COLUMN missing_since timestamptz;

-- 2. The sites allowed to show a workspace's help center inside their own
--    pages (the widget). Null means any site, as before. Each entry is an
--    origin: scheme, host and port, with no path.
ALTER TABLE workspaces
  ADD COLUMN widget_origins text[] CHECK (widget_origins IS NULL OR cardinality(widget_origins) BETWEEN 1 AND 20);

-- 3. Uploads that were never attached to a message are swept by age.
CREATE INDEX attachments_unattached_idx ON attachments (created_at) WHERE ticket_id IS NULL;
