-- The directory: who to ask.
--
-- Most of it is already known: who is on which queue, who handles which
-- service, who may manage integrations. Two things were not:
--   * who to go to when a queue's work is stuck (its escalation contact);
--   * what a person looks after, in their own words.

ALTER TABLE teams
  ADD COLUMN lead_id uuid,
  ADD FOREIGN KEY (workspace_id, lead_id) REFERENCES staff_memberships (workspace_id, id) ON DELETE SET NULL (lead_id);

ALTER TABLE staff_memberships
  -- "Refunds and chargebacks", "The warehouse integration". Shown beside their name in the directory.
  ADD COLUMN responsibilities text CHECK (responsibilities IS NULL OR char_length(responsibilities) <= 200),
  -- The last day they are away. Shown in the directory and when someone goes to mention them.
  ADD COLUMN away_until date;
