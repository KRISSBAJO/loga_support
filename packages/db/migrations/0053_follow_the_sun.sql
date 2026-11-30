-- Follow the sun.
--
-- A team spread across continents should not wake someone at 3 a.m. when a
-- colleague on the other side of the world is at their desk. A rota may now
-- cover only certain hours of each day, on a clock of its own: a Lagos rota
-- 08:00–20:00 Lagos time, a US rota 08:00–20:00 Chicago time. Outside those
-- hours nobody on it is on call. Cover still counts whenever it is set.
--
-- A step of an escalation chain may name several rotas: it pages whoever is
-- on call now in the first of them that has someone. So one chain reaches
-- Lagos in Lagos's day and the US in the US's.

ALTER TABLE oncall_schedules
  ADD COLUMN hours_from time,
  ADD COLUMN hours_to time,
  ADD COLUMN hours_timezone text CHECK (hours_timezone IS NULL OR char_length(hours_timezone) BETWEEN 1 AND 64),
  ADD CHECK ((hours_from IS NULL) = (hours_to IS NULL) AND (hours_from IS NULL) = (hours_timezone IS NULL)),
  ADD CHECK (hours_from IS NULL OR hours_from <> hours_to);

/** Whether a rota's hours include a moment. A rota with no hours covers the whole day. Hours may run past midnight. */
CREATE FUNCTION oncall_covers(p_schedule_id uuid, p_at timestamptz) RETURNS boolean
LANGUAGE sql STABLE
AS $$
  SELECT CASE
           WHEN s.hours_from IS NULL THEN true
           WHEN s.hours_from < s.hours_to THEN (p_at AT TIME ZONE s.hours_timezone)::time >= s.hours_from AND (p_at AT TIME ZONE s.hours_timezone)::time < s.hours_to
           ELSE (p_at AT TIME ZONE s.hours_timezone)::time >= s.hours_from OR (p_at AT TIME ZONE s.hours_timezone)::time < s.hours_to
         END
    FROM oncall_schedules s WHERE s.id = p_schedule_id
$$;
GRANT EXECUTE ON FUNCTION oncall_covers(uuid, timestamptz) TO logaxp_app;

-- Who is on call now: cover first, whenever it is; otherwise whoever's turn it is, inside the rota's hours.
CREATE OR REPLACE FUNCTION oncall_at(p_schedule_id uuid, p_at timestamptz DEFAULT now()) RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT COALESCE(
    (SELECT o.membership_id FROM oncall_overrides o JOIN staff_memberships m ON m.id = o.membership_id AND m.deactivated_at IS NULL
      WHERE o.schedule_id = p_schedule_id AND p_at >= o.starts_at AND p_at < o.ends_at ORDER BY o.created_at DESC LIMIT 1),
    (WITH people AS (
       SELECT om.membership_id, row_number() OVER (ORDER BY om.position) - 1 AS slot, count(*) OVER () AS total
         FROM oncall_members om JOIN staff_memberships m ON m.id = om.membership_id AND m.deactivated_at IS NULL
        WHERE om.schedule_id = p_schedule_id)
     SELECT p.membership_id FROM people p JOIN oncall_schedules s ON s.id = p_schedule_id
      WHERE oncall_covers(p_schedule_id, p_at)
        AND p.slot = (floor(GREATEST(extract(epoch FROM p_at - s.starts_at), 0) / (s.shift_days * 86400))::bigint % p.total))
  )
$$;

ALTER TABLE escalation_steps
  ADD COLUMN schedule_ids uuid[],
  DROP CONSTRAINT escalation_steps_check,
  ADD CHECK (num_nonnulls(schedule_id, membership_id, schedule_ids) = 1),
  ADD CHECK (schedule_ids IS NULL OR cardinality(schedule_ids) BETWEEN 2 AND 6);

/** Whoever is on call now in the first of several rotas that has someone, and which rota that was. */
CREATE FUNCTION oncall_first(p_schedule_ids uuid[], p_at timestamptz DEFAULT now())
RETURNS TABLE (membership_id uuid, schedule_id uuid)
LANGUAGE sql STABLE
AS $$
  SELECT oncall_at(ids.id, p_at), ids.id
    FROM unnest(p_schedule_ids) WITH ORDINALITY AS ids(id, place)
   WHERE oncall_at(ids.id, p_at) IS NOT NULL
   ORDER BY ids.place LIMIT 1
$$;
GRANT EXECUTE ON FUNCTION oncall_first(uuid[], timestamptz) TO logaxp_app;

/** Whose turn it is on a rota at a moment, by its order alone: no cover, no hours. */
CREATE OR REPLACE FUNCTION oncall_turn_member(p_schedule_id uuid, p_at timestamptz) RETURNS uuid
LANGUAGE sql STABLE
AS $$
  WITH people AS (
    SELECT om.membership_id, row_number() OVER (ORDER BY om.position) - 1 AS slot, count(*) OVER () AS total
      FROM oncall_members om JOIN staff_memberships m ON m.id = om.membership_id AND m.deactivated_at IS NULL
     WHERE om.schedule_id = p_schedule_id)
  SELECT p.membership_id FROM people p JOIN oncall_schedules s ON s.id = p_schedule_id
   WHERE p.slot = (floor(GREATEST(extract(epoch FROM p_at - s.starts_at), 0) / (s.shift_days * 86400))::bigint % p.total)
$$;
GRANT EXECUTE ON FUNCTION oncall_turn_member(uuid, timestamptz) TO logaxp_app;

/** When the hours a moment falls in end. NULL for a rota that covers the whole day, or a moment outside its hours. */
CREATE OR REPLACE FUNCTION oncall_hours_end(p_schedule_id uuid, p_at timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE
AS $$
  SELECT ((l.local::date + CASE WHEN s.hours_from > s.hours_to AND l.local::time >= s.hours_from THEN 1 ELSE 0 END) + s.hours_to) AT TIME ZONE s.hours_timezone
    FROM oncall_schedules s CROSS JOIN LATERAL (SELECT p_at AT TIME ZONE s.hours_timezone AS local) l
   WHERE s.id = p_schedule_id AND s.hours_from IS NOT NULL AND oncall_covers(p_schedule_id, p_at)
$$;
GRANT EXECUTE ON FUNCTION oncall_hours_end(uuid, timestamptz) TO logaxp_app;

/** When a rota's hours next begin, from a moment outside them. NULL for a rota that covers the whole day, or a moment inside its hours. */
CREATE OR REPLACE FUNCTION oncall_hours_open(p_schedule_id uuid, p_at timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE
AS $$
  SELECT ((l.local::date + CASE WHEN l.local::time >= s.hours_from THEN 1 ELSE 0 END) + s.hours_from) AT TIME ZONE s.hours_timezone
    FROM oncall_schedules s CROSS JOIN LATERAL (SELECT p_at AT TIME ZONE s.hours_timezone AS local) l
   WHERE s.id = p_schedule_id AND s.hours_from IS NOT NULL AND NOT oncall_covers(p_schedule_id, p_at)
$$;
GRANT EXECUTE ON FUNCTION oncall_hours_open(uuid, timestamptz) TO logaxp_app;
