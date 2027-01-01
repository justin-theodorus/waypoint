-- The order in which the core decides who wins (ADR 0030), so that a page of history can be read
-- without the rest of the trip (ADR 0033). It must match the order in history.py.
-- Nothing can be stored while it is built, which takes about 3 seconds for a million operations.
CREATE INDEX operations_history ON operations (
  trip_id,
  ((operation #>> '{timestamp,wall_ms}')::bigint),
  ((operation #>> '{timestamp,counter}')::bigint),
  replica_id COLLATE "C",
  seq
);
