-- Bastian's Proposals (#10): each Opportunity can hold uploaded proposal files
-- and/or proposal records (name, date, status, value, notes). Files live on a
-- local disk volume (PROPOSALS_DIR); the DB stores the generated on-disk name
-- (stored_name) separately from the original filename (file_name) — a filesystem
-- path is NEVER built from user input, only from the generated stored_name.
-- Deleting the Opportunity cascades its proposals. Money is bigint centimes.
CREATE TABLE IF NOT EXISTS proposals (
  id text PRIMARY KEY,
  deal_id text NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  name text NOT NULL,
  proposal_date date,
  status text,
  value_centimes bigint,
  currency text NOT NULL DEFAULT 'USD',
  notes text,
  file_name text,
  stored_name text,
  content_type text,
  size_bytes integer,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS proposals_deal_idx ON proposals (deal_id);
