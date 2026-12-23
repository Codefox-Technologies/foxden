-- Merge-P4-3b (O-138): the portal's Updates page lists the status changes a follower was emailed,
-- beside lane PS's messages and replies (0064).
--
-- 1. `portal_notice` holds either a comment (PS) or a status change, a record event (O-138): one
--    row per client contact told about it, written by the `portal.notify` job only after it read
--    the change as that contact through the portal's own read. Its key becomes two partial unique
--    indexes, one per subject (a primary key can't hold the column the other kind leaves empty).
-- 2. The portal reads a status notice, like a comment's, only on its own copy of the change:
--    `portal_event_field.told` / `.unread` on the rows of the exposed status fields the event
--    changed (the contacts of the row's account). So a notice shows exactly while that history row
--    does: the record in the account's copy, the field exposed since before the change (O-99), the
--    board live (ruling 78), and it goes when the row goes (ruling 80's exact revocation).

ALTER TABLE portal_notice DROP CONSTRAINT portal_notice_pkey;
ALTER TABLE portal_notice ALTER COLUMN comment_id DROP NOT NULL;
ALTER TABLE portal_notice ADD COLUMN event_id bigint REFERENCES record_event(id) ON DELETE CASCADE;
ALTER TABLE portal_notice ADD CONSTRAINT portal_notice_one_subject CHECK (num_nonnulls(comment_id, event_id) = 1);
CREATE UNIQUE INDEX portal_notice_comment_key ON portal_notice (principal_id, comment_id) WHERE comment_id IS NOT NULL;
CREATE UNIQUE INDEX portal_notice_event_key ON portal_notice (principal_id, event_id) WHERE event_id IS NOT NULL;
CREATE INDEX portal_notice_event_idx ON portal_notice (event_id) WHERE event_id IS NOT NULL;

ALTER TABLE portal_event_field ADD COLUMN told uuid[] NOT NULL DEFAULT '{}', ADD COLUMN unread uuid[] NOT NULL DEFAULT '{}';
GRANT SELECT (told, unread) ON portal_event_field TO wl_portal;
