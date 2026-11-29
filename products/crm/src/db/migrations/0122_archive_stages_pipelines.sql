-- Archive a pipeline stage or a whole pipeline (Corwin, 20 Oct). A used stage
-- cannot be deleted without taking its history with it, so it is archived
-- instead: its open opportunities move to another stage first, and the row
-- stays, so every audit row, funnel event and report that names it still
-- resolves. An archived pipeline keeps its closed opportunities the same way.
-- Every list of choices (pickers, the board, Settings) leaves archived rows out.
--
-- Two nullable columns with no default: a catalogue change, no rewrite. To undo
-- on a test database: DROP COLUMN archived_at on both; production rolls back
-- the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pipeline_stages ADD COLUMN archived_at timestamptz;
ALTER TABLE pipelines ADD COLUMN archived_at timestamptz;
