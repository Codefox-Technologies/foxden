-- Index the ledger's back-pointer to the timeline row.
--
-- Deleting a note, meeting or call runs
--   UPDATE google_synced_items SET activity_id = NULL WHERE activity_id = $1
-- (activities/service.ts deleteActivity) and the table had no index but its
-- primary key and the (item_kind, external_id, contact_id) unique — so every
-- timeline delete sequentially scanned the whole ledger. `retractSyncedEmails`
-- calls deleteActivity once per row inside one transaction, so clearing N
-- leftover drafts cost N full scans, getting slower exactly as the sync ledger
-- grows.
--
-- Partial: a retracted row already holds NULL and is never the target, and the
-- residue listing filters on activity_id IS NOT NULL too. `activity_id = $1`
-- implies NOT NULL, so the planner can use it for both.
--
-- Plain CREATE INDEX, not CONCURRENTLY: db-migrate.mjs runs each file inside a
-- transaction, which CONCURRENTLY cannot join.
CREATE INDEX IF NOT EXISTS google_synced_items_activity_idx
  ON google_synced_items (activity_id)
  WHERE activity_id IS NOT NULL;
