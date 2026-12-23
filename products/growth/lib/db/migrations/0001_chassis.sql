-- Growth, 0001: the chassis every Foxden product starts from (people, sessions, password resets, API keys, the job
-- outbox, the instance's settings). Normative; lib/db/schema mirrors it.
--
-- Pampas' chassis as it stands after its own later migrations, so nothing here has to be altered again:
-- a password is nullable (a person who signs in through Admin, Google or Microsoft has none; Pampas 0010), a user is
-- a person or an agent (Pampas 0016), a session carries the step-up stamp (`reauth_at`, Pampas 0006) and the suite
-- session it belongs to (`codefox_sid`, Pampas 0019), and an API key's scope is one of two words (Pampas 0009).
-- Left out: `user_invites`, which Pampas dropped unused (0015); invitations come with the shared invite store's own
-- shape when Growth has a People page. `instance_settings` keeps the company's own name and contact, the values a
-- product falls back to when Admin is not connected; the forms settings Pampas keeps there are its own.

CREATE TABLE users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text,
  role text NOT NULL DEFAULT 'member',
  kind text NOT NULL DEFAULT 'person' CONSTRAINT users_kind_check CHECK (kind IN ('person', 'agent')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ip text,
  user_agent text,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reauth_at timestamptz,
  codefox_sid text
);

CREATE INDEX sessions_codefox_sid_idx ON sessions (codefox_sid) WHERE codefox_sid IS NOT NULL;

CREATE TABLE password_reset_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);

CREATE TABLE api_keys (
  id text PRIMARY KEY,
  label text NOT NULL,
  digest_sha256 text NOT NULL UNIQUE,
  created_by text NOT NULL REFERENCES users(id),
  last_used_at timestamptz,
  scope text NOT NULL DEFAULT 'read' CONSTRAINT api_keys_scope_check CHECK (scope IN ('read', 'readwrite')),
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
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO instance_settings (id) VALUES ('default');
