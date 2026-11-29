-- Pampas Forms — 0004: upload sessions, deletion ledger, file purge columns, captcha trip (spec §13). Normative; drizzle mirrors it.

ALTER TABLE files ADD COLUMN purged_at timestamptz;
ALTER TABLE files ADD COLUMN processed_at timestamptz;
ALTER TABLE forms ADD COLUMN captcha_tripped_at timestamptz;

CREATE TABLE upload_sessions (
  id text PRIMARY KEY,
  response_id text NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
  field_id text NOT NULL,
  name text NOT NULL,
  declared_mime text NOT NULL,
  declared_size integer NOT NULL,
  received_bytes integer NOT NULL DEFAULT 0,
  next_part integer NOT NULL DEFAULT 0,
  completed_at timestamptz,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX upload_sessions_expiry_idx ON upload_sessions (expires_at) WHERE completed_at IS NULL;

CREATE TABLE deletion_ledger (
  id text PRIMARY KEY,
  kind text NOT NULL,          -- 'response' | 'draft' | 'file' | 'upload_session' | 'export'
  target_id text NOT NULL,
  form_id text,
  reason text NOT NULL,        -- 'rights_delete' | 'retention' | 'tombstone' | 'draft_expiry' | 'session_expiry' | 'export_retention' | 'unreferenced'
  storage_keys text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deletion_ledger_created_idx ON deletion_ledger (created_at);

CREATE INDEX files_response_idx ON files (response_id);
CREATE INDEX files_retention_idx ON files (retention_at) WHERE purged_at IS NULL AND retention_at IS NOT NULL;
CREATE INDEX responses_status_updated_idx ON responses (status, updated_at);
CREATE INDEX responses_deleted_idx ON responses (deleted_at) WHERE deleted_at IS NOT NULL;
