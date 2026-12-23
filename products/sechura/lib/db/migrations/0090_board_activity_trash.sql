-- Sechura Work, 0090: a board's activity and its trash (lane PAR-TRASH, gaps-spec §14).
--
-- 1. `record_event (board_id, id)`: a board's activity, newest first, a page at a time
--    (lib/core/activity/board.ts). History was only ever read per record until now, so every
--    event of a board meant a scan of the whole table.
-- 2. `record_event_field` rows of attr `board_id`, by the board a move left: a record moved to
--    another board still says so on the board it left (its `moved_board` event carries the board
--    it arrived on). Moves are rare, so the partial index is small.
-- 3. `record_tombstone`: what is left of a record an admin deleted for good from a board's
--    trash (lib/core/records/purge.ts). Deleting a record removes everything it owned, its own
--    history included (record_event cascades from record_index); the tombstone keeps only that it
--    existed: its id, display id, board, type and parent, who deleted it and when. Never its title
--    or a value. Other records' history still names its id (a link once made to it, a copy made
--    from it), and the tombstone is what lets those say "deleted record" instead of nothing.
--    `seq` is taken from record_event's own sequence, so a deletion sits in a board's activity
--    in the order it happened, paged by the same cursor as the events around it. No foreign key
--    to the board or the type: a tombstone outlives anything it names.
--
-- Cost: two index builds (record_event is read once; the partial one reads only moves) and an
-- empty table. No row is rewritten.

CREATE INDEX record_event_board_idx ON record_event (board_id, id);

CREATE INDEX record_event_field_left_board_idx ON record_event_field ((before #>> '{}'), event_id) WHERE attr = 'board_id';

CREATE TABLE record_tombstone (
  record_id       uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  board_id        uuid NOT NULL,
  object_type_id  uuid NOT NULL,
  parent_id       uuid,
  display_id      text NOT NULL CHECK (char_length(display_id) BETWEEN 1 AND 80),
  seq             bigint NOT NULL DEFAULT nextval(pg_get_serial_sequence('record_event', 'id')::regclass),
  deleted_by      uuid NOT NULL REFERENCES principal(id),
  deleted_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX record_tombstone_board_idx ON record_tombstone (board_id, seq);
ALTER TABLE record_tombstone ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON record_tombstone TO wl_app USING (true) WITH CHECK (true);
