-- Resume cursor for the Gmail first-run backfill.
--
-- The backfill walks a rep's contact book in chunks of 25 addresses. Each tick
-- runs chunks until the 90s budget is gone, and only advances auto_sync_at once
-- every chunk is drained -- so an interrupted run never strands unfetched mail
-- behind an advanced watermark. Correct, but it always restarted at chunk 0, so
-- a rep whose whole book does not fit in one tick re-ran the same opening
-- chunks forever and never reached the rest.
--
-- backfill_cursor is the index of the next chunk to run (NULL = not
-- backfilling). backfill_started_at is the instant the backfill began; the
-- watermark is set to that on completion rather than to "now", so mail that
-- arrived while the backfill was walking is picked up by the incremental
-- slices instead of being skipped over.
ALTER TABLE google_connections
  ADD COLUMN IF NOT EXISTS backfill_cursor integer,
  ADD COLUMN IF NOT EXISTS backfill_started_at timestamptz;
