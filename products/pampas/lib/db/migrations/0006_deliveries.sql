-- Pampas Forms — 0006: pairings, recipient delivery FK, digest and reauth columns, audit action index. Normative; drizzle mirrors it.
-- No pg enums — text columns validated in the app layer.

CREATE TABLE pairings (
  id text PRIMARY KEY,
  kind text NOT NULL,                              -- 'fennec' (one row per kind)
  base_url text NOT NULL,
  secret_enc text NOT NULL,                        -- secretbox under APP_SECRET (§4)
  paired_by text REFERENCES users(id) ON DELETE SET NULL,
  paired_at timestamptz NOT NULL DEFAULT now(),
  last_ok_at timestamptz
);
CREATE UNIQUE INDEX pairings_kind_uq ON pairings (kind);

-- FK rationale: recipient-subject deliveries CASCADE with their recipient —
-- the recipient purge already ledgers the recipient row, and its delivery log
-- is operational data like the attempts that cascade with deliveries;
-- response_id's CASCADE is the same pattern since 0002.
ALTER TABLE deliveries ADD CONSTRAINT deliveries_recipient_fk
  FOREIGN KEY (recipient_id) REFERENCES recipients(id) ON DELETE CASCADE;
CREATE INDEX deliveries_recipient_idx ON deliveries (recipient_id) WHERE recipient_id IS NOT NULL;
CREATE INDEX deliveries_open_idx ON deliveries (status, created_at)
  WHERE status IN ('pending', 'failed', 'dead');   -- digest fold + owner digest scans

ALTER TABLE destinations ADD COLUMN last_digest_at timestamptz;
ALTER TABLE sessions ADD COLUMN reauth_at timestamptz;
CREATE INDEX audit_events_action_at_idx ON audit_events (action, at);
