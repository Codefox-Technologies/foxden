-- Corsac Sign — 0001: full domain model.
-- This file is normative: the drizzle tables in lib/db/schema/ mirror it
-- exactly. Partial indexes live here only (drizzle carries plain indexes).
-- No pg enum types — text columns with app-layer validation.

CREATE TABLE instance_settings (
  id text PRIMARY KEY DEFAULT 'default',
  tsa_urls jsonb NOT NULL DEFAULT '["http://timestamp.digicert.com"]'::jsonb,
  reminder_cadence_days integer NOT NULL DEFAULT 3,
  reminder_cap integer NOT NULL DEFAULT 5,
  retention_years integer NOT NULL DEFAULT 7,
  registration_open boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE seal_certificates (
  id text PRIMARY KEY,
  certificate_pem text NOT NULL,
  encrypted_key_pem text NOT NULL,
  fingerprint_sha256 text NOT NULL UNIQUE,
  source text NOT NULL,
  active_from timestamptz NOT NULL DEFAULT now(),
  active_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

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
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE documents (
  id text PRIMARY KEY,
  kind text NOT NULL,
  title text NOT NULL,
  owner_id text REFERENCES users(id),
  source_file_key text,
  source_sha256 text,
  page_count integer,
  ordering text NOT NULL DEFAULT 'parallel',
  email_subject text,
  email_message text,
  otp_required boolean NOT NULL DEFAULT false,
  test_mode boolean NOT NULL DEFAULT false,
  distribution text NOT NULL DEFAULT 'email',
  direct_link_slug text UNIQUE,
  consent_text_version integer NOT NULL DEFAULT 1,
  template_id text,
  reminder_cadence_days integer,
  expires_at timestamptz,
  sent_at timestamptz,
  completed_at timestamptz,
  declined_at timestamptz,
  voided_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX documents_pending_idx ON documents (sent_at)
  WHERE sent_at IS NOT NULL AND completed_at IS NULL AND declined_at IS NULL
    AND voided_at IS NULL AND deleted_at IS NULL;
CREATE INDEX documents_draft_idx ON documents (created_at)
  WHERE sent_at IS NULL AND voided_at IS NULL AND deleted_at IS NULL;

CREATE TABLE recipients (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text NOT NULL,
  role text NOT NULL,
  order_index integer,
  signing_token text UNIQUE,
  auth_method text NOT NULL DEFAULT 'email_link',
  role_name text,
  sent_at timestamptz,
  opened_at timestamptz,
  viewed_at timestamptz,
  completed_at timestamptz,
  declined_at timestamptz,
  decline_reason text,
  reminder_count integer NOT NULL DEFAULT 0
);

CREATE INDEX recipients_document_idx ON recipients (document_id);

CREATE TABLE fields (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  recipient_id text NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  type text NOT NULL,
  page integer NOT NULL,
  x double precision NOT NULL,
  y double precision NOT NULL,
  w double precision NOT NULL,
  h double precision NOT NULL,
  required boolean NOT NULL DEFAULT false,
  read_only boolean NOT NULL DEFAULT false,
  label text,
  value text,
  signature_image_key text,
  inserted_at timestamptz
);

CREATE INDEX fields_document_idx ON fields (document_id);

CREATE TABLE otp_codes (
  id text PRIMARY KEY,
  subject text NOT NULL,
  code_hash text NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  locked_until timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_events (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  seq integer NOT NULL,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  canonical_bytes bytea NOT NULL,
  actor_name text,
  actor_email text,
  auth_method text,
  ip text,
  user_agent text,
  presented_state_hash text,
  prev_hash text NOT NULL,
  event_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX audit_doc_seq_uq ON audit_events (document_id, seq);

CREATE TABLE access_log (
  id text PRIMARY KEY,
  document_id text NOT NULL,
  type text NOT NULL,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX access_log_document_idx ON access_log (document_id);

CREATE TABLE artifact_revisions (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  revision integer NOT NULL,
  kind text NOT NULL,
  sha256 text NOT NULL,
  file_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX artifact_doc_rev_uq ON artifact_revisions (document_id, revision);

CREATE TABLE webhooks (
  id text PRIMARY KEY,
  url text NOT NULL,
  secret text NOT NULL,
  events jsonb NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (
  id text PRIMARY KEY,
  webhook_id text NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event text NOT NULL,
  payload jsonb NOT NULL,
  attempt integer NOT NULL DEFAULT 1,
  status_code integer,
  response_snippet text,
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX webhook_deliveries_webhook_idx ON webhook_deliveries (webhook_id);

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
