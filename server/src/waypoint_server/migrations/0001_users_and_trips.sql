-- IDs are lowercase hexadecimal, because operations carry them (ADR 0009).
CREATE DOMAIN hex_id AS text CHECK (VALUE ~ '^[0-9a-f]{32}$');

CREATE TABLE users (
  id hex_id PRIMARY KEY,
  email text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sign_in_codes (
  challenge_hash bytea PRIMARY KEY,
  email text NOT NULL,
  code_hash bytea NOT NULL,
  guesses_left integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sign_in_codes_expires_at ON sign_in_codes (expires_at);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id hex_id NOT NULL REFERENCES users,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_expires_at ON sessions (expires_at);

-- The values a trip was created with. Changes to them are operations (ADR 0008).
CREATE TABLE trips (
  id hex_id PRIMARY KEY,
  name text NOT NULL,
  destination text NOT NULL,
  start_date date NOT NULL,
  day_count integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE members (
  trip_id hex_id NOT NULL REFERENCES trips,
  user_id hex_id NOT NULL REFERENCES users,
  role text NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  PRIMARY KEY (trip_id, user_id)
);
CREATE INDEX members_user_id ON members (user_id);
CREATE UNIQUE INDEX members_one_owner ON members (trip_id) WHERE role = 'owner';
