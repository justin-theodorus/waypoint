-- The newest snapshot of each trip. Unlike operations, it can be deleted and is then built again
-- (ADR 0006).
CREATE TABLE snapshots (
  trip_id hex_id PRIMARY KEY REFERENCES trips,
  -- What it covers, and how many operations it holds, to read without the snapshot itself.
  version_vector jsonb NOT NULL,
  operation_count integer NOT NULL,
  -- json keeps the text as it was written, and the server passes that on.
  snapshot json NOT NULL
);
