-- Sechura Work, 0058: when each field was last exposed on a portal board
-- (O-99, lane LK's finding LK-1). Lane PF.
--
-- A client's view of a field's history starts when that field was last
-- exposed to them on that board, as a record's starts when the record was
-- last shown (O-77, portal_record.shown_since). `exposed_since` maps each id
-- in exposed_field_ids to the newest record_event id allocated when the field
-- became exposed (set by set_board_portal, lib/portal/config.ts); the
-- projection folds a field's history only from after it. A field exposed
-- before this migration has no entry and keeps the record's boundary alone.
-- Internal: wl_portal has no grant on board_portal.
ALTER TABLE board_portal ADD COLUMN exposed_since jsonb NOT NULL DEFAULT '{}'::jsonb
  CHECK (jsonb_typeof(exposed_since) = 'object');
