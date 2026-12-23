-- Sechura — 0017 (Phase 2 lane VS, C17): personal vs shared views, per-view lock.
--
-- A SHARED view (owner_id NULL) is board configuration: every reader of the
-- board sees it and changing it is a change set (lane D's view ops), which the
-- board owner approves. A PERSONAL view (owner_id set) is its creator's alone:
-- any reader of the board may keep them, no approval, and nobody else can see,
-- list or address one (not_found). Personal views are not configuration: they
-- stay out of the config model, proposals, rollbacks and conversion dependents.
--
-- Keys are unique per namespace: shared keys per board, personal keys per
-- (board, owner), so neither side can learn of the other through a collision.
--
-- A LOCKED shared view's definition (filter, sort, grouping, columns, layout)
-- can be changed only by the board's owner or a workspace admin.

ALTER TABLE board_view
  ADD COLUMN owner_id  uuid REFERENCES principal(id),
  ADD COLUMN locked_at timestamptz,
  ADD COLUMN locked_by uuid REFERENCES principal(id),
  -- Only a shared view can be locked (a personal view has one editor already).
  ADD CONSTRAINT board_view_lock_shared CHECK (owner_id IS NULL OR locked_at IS NULL),
  ADD CONSTRAINT board_view_lock_by CHECK ((locked_at IS NULL) = (locked_by IS NULL));

ALTER TABLE board_view DROP CONSTRAINT board_view_board_id_key_key;
CREATE UNIQUE INDEX board_view_shared_key ON board_view (board_id, key) WHERE owner_id IS NULL;
CREATE UNIQUE INDEX board_view_personal_key ON board_view (board_id, owner_id, key) WHERE owner_id IS NOT NULL;
CREATE INDEX board_view_owner_idx ON board_view (owner_id, board_id) WHERE owner_id IS NOT NULL AND archived_at IS NULL;
