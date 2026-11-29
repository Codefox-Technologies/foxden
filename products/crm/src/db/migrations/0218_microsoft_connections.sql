-- Microsoft 365 mail and calendar (FNC-530, 4 Nov): the twin of
-- google_connections, one row per person who connected Outlook. Its own table
-- rather than a provider column on google_connections, because a person may
-- connect both and every Google read keys on user_id alone. The columns match
-- google_connections one for one (0006, 0046, the backfill pair) so the one
-- sync brain keeps the same bookkeeping for both: token_cache is encrypted
-- under its own key purpose, auto_sync_at is the mail watermark,
-- backfill_cursor resumes a first-run backfill.
--
-- No change to google_synced_items: Outlook mail is keyed on the same RFC
-- Message-ID as Gmail (one entry when both mailboxes hold the message), and
-- Outlook events on 'ms:' || iCalUId, which no Google event id starts with.
CREATE TABLE microsoft_connections (
  user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  account_email text,
  tenant_id text,
  token_cache text NOT NULL,
  scopes text NOT NULL DEFAULT '',
  auto_sync_at timestamptz,
  auto_sync_note text,
  backfill_cursor integer,
  backfill_started_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
