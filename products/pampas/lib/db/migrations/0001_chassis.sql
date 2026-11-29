-- Pampas Forms — 0001: chassis tables copied from Corsac (auth, api keys, job outbox, instance settings). Normative; drizzle mirrors it.

CREATE TABLE users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'member',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip text,
  user_agent text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE password_reset_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE user_invites (
  id text PRIMARY KEY,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  invited_by text NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE api_keys (
  id text PRIMARY KEY,
  label text NOT NULL,
  digest_sha256 text NOT NULL UNIQUE,
  created_by text NOT NULL REFERENCES users(id),
  last_used_at timestamptz,
  scope text NOT NULL DEFAULT 'read',
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE job_outbox (
  id text PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  run_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  idempotency_key text UNIQUE,
  last_error text,
  locked_at timestamptz,
  locked_by text,
  lease_generation integer NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX job_outbox_poll_idx ON job_outbox (status, run_at);
CREATE INDEX job_outbox_running_lease_idx ON job_outbox (lease_expires_at);

CREATE TABLE instance_settings (
  id text PRIMARY KEY DEFAULT 'default',
  org_name text,
  operator_contact text,
  reminder_cadence_days integer NOT NULL DEFAULT 3,
  reminder_cap integer NOT NULL DEFAULT 3,
  draft_retention_days integer NOT NULL DEFAULT 30,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO instance_settings (id) VALUES ('default');
