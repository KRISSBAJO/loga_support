-- Release 4, part one: service targets that count working time.
--
-- Until now a request was due a fixed number of minutes after it arrived,
-- nights and weekends included. A team that works 9 to 5 was "late" on
-- everything sent on a Friday evening. From here a workspace says when it
-- works (a time zone, hours for each weekday, and holidays), and its targets
-- count only that time.
--
-- Two targets:
--   first/next response   how long the team may take to answer; restarts each
--                         time the customer writes.
--   resolution (optional) how long the whole request may take; stops while the
--                         team is waiting for the customer and carries on,
--                         with what was left, when they answer.
--
-- The arithmetic lives here, in two functions, so every path that sets a due
-- time uses the same one and a report can be explained from the same rules.

ALTER TABLE workspaces
  ADD COLUMN timezone text NOT NULL DEFAULT 'UTC',
  -- { "mon": [["09:00","17:00"]], ... } with keys sun..sat. A day that is
  -- missing or empty is a day off. No hours at all means round the clock.
  ADD COLUMN business_hours jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN resolution_target_minutes integer CHECK (resolution_target_minutes IS NULL OR resolution_target_minutes > 0);

-- Days the team does not work, whatever the weekday.
CREATE TABLE holidays (
  workspace_id  uuid NOT NULL REFERENCES workspaces (id),
  day           date NOT NULL,
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  PRIMARY KEY (workspace_id, day)
);
ALTER TABLE holidays ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON holidays
  USING (workspace_id = current_workspace_id())
  WITH CHECK (workspace_id = current_workspace_id());
ALTER TABLE holidays FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON holidays TO logaxp_app;

ALTER TABLE tickets
  ADD COLUMN resolution_due_at timestamptz,
  -- Set while the resolution clock is stopped: the working minutes that were left.
  ADD COLUMN resolution_remaining_minutes integer,
  -- When a target was missed. Kept as a fact about the request, for reports.
  ADD COLUMN response_breached_at timestamptz,
  ADD COLUMN resolution_breached_at timestamptz;

CREATE INDEX tickets_resolution_due_idx ON tickets (workspace_id, resolution_due_at) WHERE status = 'open' AND resolution_due_at IS NOT NULL;

/** True when the workspace keeps hours at all. Without any, every minute counts. */
CREATE FUNCTION keeps_business_hours(p_hours jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$
  SELECT EXISTS (SELECT 1 FROM jsonb_each(COALESCE(p_hours, '{}'::jsonb)) AS day WHERE jsonb_typeof(day.value) = 'array' AND jsonb_array_length(day.value) > 0)
$$;

/**
 * The moment that is p_minutes of working time after p_from, for the current
 * workspace. Walks forward a day at a time through the workspace's own
 * calendar: its time zone, its hours for that weekday, and its holidays.
 */
CREATE FUNCTION add_business_minutes(p_from timestamptz, p_minutes integer) RETURNS timestamptz
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  tz text;
  hours jsonb;
  local_from timestamp;
  d date;
  remaining integer := p_minutes;
  slot jsonb;
  opens timestamp;
  closes timestamp;
  available integer;
  weekdays constant text[] := ARRAY['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
BEGIN
  IF p_from IS NULL OR p_minutes IS NULL THEN RETURN NULL; END IF;
  SELECT w.timezone, w.business_hours INTO tz, hours FROM workspaces w WHERE w.id = current_workspace_id();
  IF tz IS NULL OR NOT keeps_business_hours(hours) THEN
    RETURN p_from + make_interval(mins => p_minutes);
  END IF;

  local_from := p_from AT TIME ZONE tz;
  d := local_from::date;
  FOR i IN 0..400 LOOP
    IF NOT EXISTS (SELECT 1 FROM holidays h WHERE h.workspace_id = current_workspace_id() AND h.day = d) THEN
      FOR slot IN
        SELECT s.value FROM jsonb_array_elements(COALESCE(hours -> weekdays[extract(dow FROM d)::int + 1], '[]'::jsonb)) AS s ORDER BY s.value ->> 0
      LOOP
        opens := d + (slot ->> 0)::time;
        closes := d + (slot ->> 1)::time;
        IF opens < local_from THEN opens := local_from; END IF;
        IF closes > opens THEN
          available := floor(extract(epoch FROM closes - opens) / 60);
          IF available >= remaining THEN
            RETURN (opens + make_interval(mins => remaining)) AT TIME ZONE tz;
          END IF;
          remaining := remaining - available;
        END IF;
      END LOOP;
    END IF;
    d := d + 1;
  END LOOP;
  -- No working time in over a year (every day a holiday): fall back to the clock.
  RETURN p_from + make_interval(mins => p_minutes);
END $$;

/** The working minutes between two moments, for the current workspace. Zero if p_to is not after p_from. */
CREATE FUNCTION business_minutes_between(p_from timestamptz, p_to timestamptz) RETURNS integer
LANGUAGE plpgsql STABLE
AS $$
DECLARE
  tz text;
  hours jsonb;
  local_from timestamp;
  local_to timestamp;
  d date;
  total integer := 0;
  slot jsonb;
  opens timestamp;
  closes timestamp;
  weekdays constant text[] := ARRAY['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
BEGIN
  IF p_from IS NULL OR p_to IS NULL THEN RETURN NULL; END IF;
  IF p_to <= p_from THEN RETURN 0; END IF;
  SELECT w.timezone, w.business_hours INTO tz, hours FROM workspaces w WHERE w.id = current_workspace_id();
  IF tz IS NULL OR NOT keeps_business_hours(hours) THEN
    RETURN floor(extract(epoch FROM p_to - p_from) / 60);
  END IF;

  local_from := p_from AT TIME ZONE tz;
  local_to := p_to AT TIME ZONE tz;
  d := local_from::date;
  -- Bounded: a span of more than about three years is counted up to there.
  FOR i IN 0..1100 LOOP
    EXIT WHEN d > local_to::date;
    IF NOT EXISTS (SELECT 1 FROM holidays h WHERE h.workspace_id = current_workspace_id() AND h.day = d) THEN
      FOR slot IN
        SELECT s.value FROM jsonb_array_elements(COALESCE(hours -> weekdays[extract(dow FROM d)::int + 1], '[]'::jsonb)) AS s
      LOOP
        opens := greatest(d + (slot ->> 0)::time, local_from);
        closes := least(d + (slot ->> 1)::time, local_to);
        IF closes > opens THEN
          total := total + floor(extract(epoch FROM closes - opens) / 60);
        END IF;
      END LOOP;
    END IF;
    d := d + 1;
  END LOOP;
  RETURN total;
END $$;

GRANT EXECUTE ON FUNCTION keeps_business_hours(jsonb) TO logaxp_app;
GRANT EXECUTE ON FUNCTION add_business_minutes(timestamptz, integer) TO logaxp_app;
GRANT EXECUTE ON FUNCTION business_minutes_between(timestamptz, timestamptz) TO logaxp_app;
