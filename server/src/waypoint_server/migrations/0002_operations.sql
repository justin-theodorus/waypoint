-- The last sequence number stored from each replica, and the one user it belongs to (ADR 0011).
CREATE TABLE replicas (
  trip_id hex_id NOT NULL REFERENCES trips,
  replica_id hex_id NOT NULL,
  user_id hex_id NOT NULL REFERENCES users,
  last_seq bigint NOT NULL CHECK (last_seq > 0),
  PRIMARY KEY (trip_id, replica_id)
);

-- Rows are never changed or deleted (ADR 0006).
CREATE TABLE operations (
  trip_id hex_id NOT NULL,
  replica_id hex_id NOT NULL,
  seq bigint NOT NULL,
  -- An operation always comes after the ones it depends on.
  position bigint GENERATED ALWAYS AS IDENTITY,
  operation jsonb NOT NULL,
  PRIMARY KEY (trip_id, replica_id, seq),
  FOREIGN KEY (trip_id, replica_id) REFERENCES replicas
);

-- What a trip says is now read from its operations. Trips made before this have none, and nothing
-- is deployed yet, so they are dropped.
DELETE FROM members;
DELETE FROM trips;
ALTER TABLE trips
  DROP COLUMN name,
  DROP COLUMN destination,
  DROP COLUMN start_date,
  DROP COLUMN day_count;
