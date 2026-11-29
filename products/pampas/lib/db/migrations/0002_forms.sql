-- Pampas Forms — 0002: the forms domain (spec §4). Normative; drizzle mirrors it.
-- No pg enums — text columns validated in the app layer.

CREATE TABLE forms (
  id text PRIMARY KEY,
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft',             -- draft | published | closed
  working_definition jsonb NOT NULL,
  definition_revision integer NOT NULL DEFAULT 1,
  published_version_id text,                        -- FK added below (circular)
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,      -- instance policy, never exported (spec §4)
  allowed_origins text[] NOT NULL DEFAULT '{}',
  custom_head_html text,
  custom_head_hosts text[] NOT NULL DEFAULT '{}',
  test_mode boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE form_versions (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  number integer NOT NULL,
  definition jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  uploads_closed_at timestamptz,
  UNIQUE (form_id, number)
);
ALTER TABLE forms ADD CONSTRAINT forms_published_version_fk FOREIGN KEY (published_version_id) REFERENCES form_versions(id);

CREATE TABLE responses (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  version_id text NOT NULL REFERENCES form_versions(id),
  recipient_id text,                                -- FK lands with recipients in Plan 6
  status text NOT NULL DEFAULT 'draft',             -- draft | submitted | edited | deleted
  resume_token_hash text NOT NULL UNIQUE,
  rights_token_hash text UNIQUE,
  verified_email text,
  verified_at timestamptz,
  hidden jsonb NOT NULL DEFAULT '{}'::jsonb,
  utm jsonb NOT NULL DEFAULT '{}'::jsonb,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,          -- deviceClass, startedAt, submittedAt, durationMs, ip*, ipExpiresAt
  current_page text,
  suspected_spam boolean NOT NULL DEFAULT false,
  spam_reasons text[] NOT NULL DEFAULT '{}',
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  submitted_at timestamptz,
  edited_at timestamptz,
  deleted_at timestamptz,
  test_mode boolean NOT NULL DEFAULT false
);
CREATE INDEX responses_form_status_idx ON responses(form_id, status, submitted_at);
CREATE INDEX responses_drafts_sweep_idx ON responses(updated_at) WHERE status = 'draft';

CREATE TABLE answers (
  id text PRIMARY KEY,
  response_id text NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  version_id text NOT NULL REFERENCES form_versions(id),
  field_id text NOT NULL,
  field_key text NOT NULL,
  value jsonb,
  text text,
  UNIQUE (response_id, field_id)
);
CREATE INDEX answers_form_key_idx ON answers(form_id, field_key);

CREATE TABLE files (
  id text PRIMARY KEY,
  response_id text NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
  field_id text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  name text NOT NULL,
  size integer NOT NULL,
  declared_mime text NOT NULL,
  sniffed_mime text,
  scan_status text NOT NULL DEFAULT 'skipped',      -- pending | clean | infected | skipped
  retention_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE destinations (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  type text NOT NULL,                               -- email_notify | auto_reply | webhook | fennec
  config jsonb NOT NULL DEFAULT '{}'::jsonb,        -- secrets inside are secretbox-encrypted
  frequency text NOT NULL DEFAULT 'immediate',      -- immediate | hourly | daily
  enabled boolean NOT NULL DEFAULT true,
  disabled_reason text,
  consecutive_failures integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE deliveries (
  id text PRIMARY KEY,
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  event text NOT NULL,                              -- response.submitted | response.edited | response.deleted | recipient.opened | recipient.started
  response_id text REFERENCES responses(id) ON DELETE CASCADE,
  recipient_id text,
  status text NOT NULL DEFAULT 'pending',           -- pending | delivered | failed | dead
  attempts integer NOT NULL DEFAULT 0,
  last_status_code integer,
  last_error text,
  payload_hash text,
  replay_of text REFERENCES deliveries(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((response_id IS NOT NULL)::int + (recipient_id IS NOT NULL)::int = 1)
);
CREATE INDEX deliveries_destination_idx ON deliveries(destination_id, created_at);

CREATE TABLE delivery_attempts (
  id text PRIMARY KEY,
  delivery_id text NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  status_code integer,
  duration_ms integer,
  request_headers jsonb,
  response_headers jsonb,
  response_body text,                               -- ≤ 4 KB, scrubbed (spec §8)
  error text
);

CREATE TABLE exports (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  kind text NOT NULL,                               -- csv | json
  storage_key text,
  status text NOT NULL DEFAULT 'pending',           -- pending | ready | failed
  requested_by text REFERENCES users(id),
  retention_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id text PRIMARY KEY,
  actor_type text NOT NULL,                         -- user | apiKey | mcp | respondent | system
  actor_id text,
  action text NOT NULL,
  target_type text,
  target_id text,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,          -- ids and counts only, never PII (spec §4)
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_at_idx ON audit_events(at);
