-- A colour for each queue.
--
-- In a list of requests every queue read the same: a word in grey. A colour
-- lets the eye sort a mixed list before it reads. Each queue gets one when it
-- is made, the one least used so far, and an administrator can change it.
-- The name is always shown beside it: the colour is never the only signal.

ALTER TABLE teams ADD COLUMN color text
  CHECK (color IN ('plum', 'blue', 'teal', 'green', 'amber', 'orange', 'rose', 'slate'));

-- Queues that exist already: the catch-all is the quiet one, the rest take turns.
ALTER TABLE teams NO FORCE ROW LEVEL SECURITY;
UPDATE teams SET color = 'slate' WHERE is_fallback;
WITH ranked AS (
  SELECT id, (row_number() OVER (PARTITION BY workspace_id ORDER BY created_at, id) - 1) % 7 AS turn
    FROM teams WHERE NOT is_fallback
)
UPDATE teams t SET color = (ARRAY['plum', 'blue', 'teal', 'green', 'amber', 'orange', 'rose'])[r.turn + 1]
  FROM ranked r WHERE r.id = t.id;
ALTER TABLE teams FORCE ROW LEVEL SECURITY;

ALTER TABLE teams ALTER COLUMN color SET NOT NULL;

/** A new queue with no colour said takes the one its workspace has used least. The catch-all takes the quiet one. */
CREATE FUNCTION queue_takes_a_colour() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.color IS NOT NULL THEN RETURN NEW; END IF;
  IF NEW.is_fallback THEN
    NEW.color := 'slate';
    RETURN NEW;
  END IF;
  SELECT p.name INTO NEW.color
    FROM unnest(ARRAY['plum', 'blue', 'teal', 'green', 'amber', 'orange', 'rose']) WITH ORDINALITY AS p(name, turn)
    LEFT JOIN teams t ON t.workspace_id = NEW.workspace_id AND t.color = p.name
   GROUP BY p.name, p.turn
   ORDER BY count(t.id), p.turn
   LIMIT 1;
  RETURN NEW;
END $$;
CREATE TRIGGER queue_takes_a_colour BEFORE INSERT ON teams FOR EACH ROW EXECUTE FUNCTION queue_takes_a_colour();
