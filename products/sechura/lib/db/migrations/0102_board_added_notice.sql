-- Being added to a board tells the person (kind `shared`). Every notice until now was about a record,
-- so one about a board needs a column of its own: `board_id`, and no record or event. `actor_id` is who
-- added them and `sort_key` its place in the bell, as a reminder's (0087).
--
-- Cost: one nullable column and two dropped NOT NULLs (catalogue only); the kind and shape checks are
-- validated, a scan of notification. The foreign key's column is empty, so it adds nothing.
ALTER TABLE notification ADD COLUMN board_id uuid REFERENCES board(id) ON DELETE CASCADE;
ALTER TABLE notification ALTER COLUMN record_id DROP NOT NULL, ALTER COLUMN event_id DROP NOT NULL;
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed','automation','approval','reply','reminder','request','shared'));
ALTER TABLE notification ADD CONSTRAINT notification_board_shape
  CHECK (CASE WHEN kind = 'shared' THEN board_id IS NOT NULL AND actor_id IS NOT NULL AND sort_key IS NOT NULL AND record_id IS NULL AND event_id IS NULL
    ELSE board_id IS NULL AND record_id IS NOT NULL AND event_id IS NOT NULL END);
