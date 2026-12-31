CREATE TABLE invites (
  id hex_id PRIMARY KEY,
  trip_id hex_id NOT NULL REFERENCES trips,
  token_hash bytea NOT NULL UNIQUE,
  role text NOT NULL CHECK (role IN ('editor', 'viewer')),
  expires_at timestamptz NOT NULL
);
CREATE INDEX invites_trip_id ON invites (trip_id);
