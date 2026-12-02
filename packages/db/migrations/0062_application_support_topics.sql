ALTER TABLE routing_rules
  ADD COLUMN topic_label text,
  ADD COLUMN topic_visible boolean NOT NULL DEFAULT true,
  ADD COLUMN topic_position smallint NOT NULL DEFAULT 0,
  ADD CONSTRAINT routing_public_topic CHECK (
    topic_label IS NULL OR (
      application_id IS NOT NULL AND category IS NOT NULL
      AND length(btrim(topic_label)) BETWEEN 1 AND 80
      AND topic_position BETWEEN 0 AND 100
    )
  );
