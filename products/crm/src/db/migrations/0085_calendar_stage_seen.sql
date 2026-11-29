-- Play 19, the gap turning it on exposed (Bastian: "it's been about an hour and
-- fennec has not updated it to discovery booked").
--
-- The calendar sync's licence to move a lead was "this run is the one that
-- first claimed the (event, contact) ledger row". That conflates two different
-- questions: has the TIMELINE seen this booking, and has the STAGE MACHINE seen
-- it. Every booking already on a rep's calendar was claimed for its timeline
-- stub long before `calendar_lead_status` was ever switched on, so the moment
-- somebody switches it on, none of them may move a lead — including meetings
-- still days away, which is exactly what the flag's own description promises
-- ("no meeting already in the PAST can move anything").
--
-- So the stage machine gets its own mark. Null means it has never been allowed
-- to look at this booking; the floor still decides whether a booking it now
-- looks at is historical.
ALTER TABLE google_synced_items ADD COLUMN stage_seen_at timestamptz;

-- A booking claimed while the flag was already on WAS offered to the stage
-- machine, on the tick that claimed it, so its turn is spent: stamping those
-- keeps this migration from re-offering two months of future meetings on the
-- first tick after deploy, or overruling a rep who moved one back by hand. The
-- floor is when the flag went on, so `created_at >= floor` is exactly that set.
--
-- Anything else is left null on purpose — including every booking claimed
-- before the flag went on, which is the whole point of the column. A missing or
-- blank floor makes the comparison null and stamps nothing, which is right for
-- the one instance shape that reaches it: flag on, no floor, every move refused
-- with `no_floor`, so nothing has ever been looked at.
UPDATE google_synced_items g
SET stage_seen_at = g.created_at
WHERE g.item_kind = 'event'
  AND EXISTS (
    SELECT 1 FROM app_settings WHERE key = 'calendar_lead_status' AND value = 'true'
  )
  AND g.created_at >= (
    SELECT NULLIF(value, '')::timestamptz FROM app_settings WHERE key = 'calendar_lead_status_from'
  );
