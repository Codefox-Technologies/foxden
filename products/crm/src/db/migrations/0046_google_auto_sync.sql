-- Google auto-sync (Bastian: "emails are not pulling through onto the CRM").
-- Background sync persists Gmail messages + Calendar events involving known
-- contacts onto their timelines. This ledger is the dedup boundary:
-- external_id is the RFC Message-ID header for emails (stable across every
-- rep's mailbox — Gmail's own ids are per-mailbox) and the event id for
-- calendar entries, so two connected reps on the same thread produce ONE
-- timeline entry per contact.
CREATE TABLE google_synced_items (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_kind text NOT NULL, -- 'email' | 'event'
  external_id text NOT NULL,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  activity_id text,
  -- Event start ISO — a changed fingerprint means the meeting was rescheduled
  -- and the existing activity is updated in place instead of duplicated.
  fingerprint text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (item_kind, external_id, contact_id)
);

ALTER TABLE google_connections ADD COLUMN auto_sync_at timestamptz;
ALTER TABLE google_connections ADD COLUMN auto_sync_note text;
