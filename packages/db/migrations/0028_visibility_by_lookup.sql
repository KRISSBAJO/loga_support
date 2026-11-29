-- Visibility by lookup, not by scan.
--
-- Thirteen tables hold rows that belong to a request (or an article, or an
-- incident) and are visible exactly when that parent is. Their row rule said
-- so as
--     ticket_id IN (SELECT id FROM tickets)
-- which the planner runs by reading every request the person can see, and
-- checking who may see each one, before it looks at a single message. The
-- load test measured it: an agent's inbox list took 81 ms in a workspace of
-- 2,700 requests against 0.1 ms without the check, and it grows with the
-- workspace. Every read of messages, events, files and notifications by a
-- signed-in agent paid it.
--
-- The rule now asks about the one parent each row belongs to:
--     EXISTS (SELECT 1 FROM tickets t WHERE t.id = <row>.ticket_id)
-- which is one index lookup for each row read. The parent's own row rule
-- still decides whether it is visible, so who can see what is unchanged: a
-- row is visible if and only if its parent is, as before. Only the wording
-- of the question changed.

DO $$
DECLARE
  child text;
  rule text;
BEGIN
  -- Rows of a request. Outside any desk or person (the worker, a migration) the workspace is enough.
  FOREACH child IN ARRAY ARRAY['ai_usage', 'approvals', 'fulfilment_tasks', 'messages', 'notifications',
                               'ticket_context_snapshots', 'ticket_events', 'ticket_participants'] LOOP
    rule := format(
      'workspace_id = current_workspace_id()
       AND ((current_desk() IS NULL AND current_staff_id() IS NULL)
            OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = %1$I.ticket_id))', child);
    EXECUTE format('ALTER POLICY tenant_isolation ON %I USING (%s) WITH CHECK (%s)', child, rule, rule);
  END LOOP;

  -- A file that has been uploaded but not yet sent belongs to no request.
  rule := 'workspace_id = current_workspace_id()
           AND ((current_desk() IS NULL AND current_staff_id() IS NULL)
                OR ticket_id IS NULL
                OR EXISTS (SELECT 1 FROM tickets t WHERE t.id = attachments.ticket_id))';
  EXECUTE format('ALTER POLICY tenant_isolation ON attachments USING (%s) WITH CHECK (%s)', rule, rule);

  -- Seen only with the request, whoever asks.
  FOREACH child IN ARRAY ARRAY['incident_tickets', 'knowledge_gaps'] LOOP
    rule := format('workspace_id = current_workspace_id() AND EXISTS (SELECT 1 FROM tickets t WHERE t.id = %1$I.ticket_id)', child);
    EXECUTE format('ALTER POLICY tenant_isolation ON %I USING (%s) WITH CHECK (%s)', child, rule, rule);
  END LOOP;

  rule := 'workspace_id = current_workspace_id() AND EXISTS (SELECT 1 FROM articles a WHERE a.id = article_feedback.article_id)';
  EXECUTE format('ALTER POLICY tenant_isolation ON article_feedback USING (%s) WITH CHECK (%s)', rule, rule);

  rule := 'workspace_id = current_workspace_id() AND EXISTS (SELECT 1 FROM incidents i WHERE i.id = incident_updates.incident_id)';
  EXECUTE format('ALTER POLICY tenant_isolation ON incident_updates USING (%s) WITH CHECK (%s)', rule, rule);
END $$;

-- The second cost the load test found is on requests themselves. Who may see a
-- request was asked of a function once for every request read: counting 2,700
-- open requests took 33 ms for a signed-in agent and 2 ms without the check.
--
-- On the customer desk the answer does not depend on the request at all: an
-- agent who works that desk sees every request on it. So that answer is now
-- worked out once for the whole query, and the per-request function is kept
-- for the employee desk, where the service and confidentiality of each
-- request do decide it.
--
-- For a customer-desk request, staff_can_see() is true exactly when the person
-- is an active member of this workspace who works the customer desk, which is
-- what this function says.
CREATE FUNCTION staff_works_customer_desk() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM staff_memberships m
     WHERE m.id = current_staff_id()
       AND m.workspace_id = current_workspace_id()
       AND m.deactivated_at IS NULL
       AND 'customer' = ANY (m.desks)
  )
$$;
REVOKE ALL ON FUNCTION staff_works_customer_desk() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff_works_customer_desk() TO logaxp_app;

ALTER POLICY tenant_isolation ON tickets
  USING (workspace_id = current_workspace_id()
         AND (current_desk() IS NULL OR desk = current_desk())
         AND (current_staff_id() IS NULL
              OR (desk = 'customer' AND (SELECT staff_works_customer_desk()))
              OR (desk <> 'customer' AND staff_can_see(current_staff_id(), desk, service_id, confidential))))
  WITH CHECK (workspace_id = current_workspace_id()
              AND (current_desk() IS NULL OR desk = current_desk())
              AND (current_staff_id() IS NULL
                   OR (desk = 'customer' AND (SELECT staff_works_customer_desk()))
                   OR (desk <> 'customer' AND staff_can_see(current_staff_id(), desk, service_id, confidential))));
