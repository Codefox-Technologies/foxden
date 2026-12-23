-- Documents sent for signature from a record, through Corsac.
--
-- A row is made when a person presses Send, before Corsac is asked for anything, so nothing is ever out that no row
-- knows of. The document itself lives in Corsac: here is its id, its title, who was asked and where it stands, read back
-- by the worker while it is out (lib/signatures). One that was never sent leaves no row.
--
-- The rows go with their record (ON DELETE CASCADE). The client portal has no grant on them.
--
-- Cost: one new, empty table.

CREATE TABLE record_signature (
  -- Made by the screen that sends it, so the same press twice is one row and one document.
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  title         text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- [{name, email, role, completedAt, declinedAt}], as Corsac last answered.
  people        jsonb NOT NULL CHECK (jsonb_typeof(people) = 'array'),
  -- Corsac's document, from the moment it is made.
  document_id   text UNIQUE CHECK (document_id IS NULL OR document_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  status        text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'completed', 'declined', 'voided', 'expired')),
  sent_by       uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  ended_at      timestamptz,
  checked_at    timestamptz,
  CONSTRAINT record_signature_out CHECK (status = 'sending' OR document_id IS NOT NULL)
);
CREATE INDEX record_signature_record_idx ON record_signature (record_id, created_at);
CREATE INDEX record_signature_open_idx ON record_signature (checked_at NULLS FIRST) WHERE status IN ('sending', 'sent');
ALTER TABLE record_signature ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON record_signature TO wl_app USING (true) WITH CHECK (true);
