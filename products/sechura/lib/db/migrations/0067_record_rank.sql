-- Lane RD-RO (O-168): a record's place in its board's manual order, as monday's items have.
--
-- Every per-type table gets `rank`: a fractional index (lib/core/records/rank.ts), compared byte by
-- byte (COLLATE "C"), unique within a board. A view without a sort lists a board by it, so a row or
-- a card dragged to a spot stays there; a move writes one row and never renumbers a group, because a
-- key can always be made between two others. createTypeTable (lib/core/ddl/manager.ts) writes the
-- same column and index for a new type.
--
-- The backfill keeps today's default order, which was `id` (a UUIDv7: creation order): a record's key is
-- "a0" and its id's 32 hex digits without trailing zeros (lib/core/records/rank.ts backfillRank), so keys
-- sort exactly as ids do, are unique, and need no window over the board. It is one rewrite of each table
-- (ALTER COLUMN ... TYPE ... USING), which rebuilds its indexes in bulk: an UPDATE of every row added a new
-- entry to every index, row by row (17.7 s on the 100k bench board, against 3.1 s this way). Archived
-- records get one too, so a restore puts a record back where it was.
--
-- `reordered` is the event a placement writes (one history row, attr `rank`, its key before and after):
-- what undo replays, and what live viewers hear. A placement changes neither the record's version nor
-- its updated_at: its place is not its content.

DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname ~ '^rec_[0-9a-f]{32}$' ORDER BY 1
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN rank text COLLATE "C"', t);
    EXECUTE format($f$ALTER TABLE %I ALTER COLUMN rank TYPE text COLLATE "C" USING ('a0' || rtrim(replace(id::text, '-', ''), '0')),
                     ALTER COLUMN rank SET NOT NULL$f$, t);
    EXECUTE format('CREATE UNIQUE INDEX %I ON %I (board_id, rank)', t || '_rank', t);
  END LOOP;
END $$;

ALTER TABLE record_event DROP CONSTRAINT record_event_kind_check;
ALTER TABLE record_event ADD CONSTRAINT record_event_kind_check CHECK (kind IN ('created','updated','stage_changed','moved_board',
  'archived','restored','linked','unlinked','reparented','commented','converted','time_logged','comment_changed','reordered'));

ALTER TABLE record_event_field DROP CONSTRAINT record_event_field_attr_check;
ALTER TABLE record_event_field ADD CONSTRAINT record_event_field_attr_check
  CHECK (attr IS NULL OR attr IN ('title','parent_id','board_id','client_account_id','archived_at','rank'));
