-- Lane PS (Phase 4; PRD §10.5; O-132, O-133): what a client contact is told in the portal, and the
-- board's "follow" switch.
--
-- 1. `portal_notice`: one row per client contact told about one client-visible staff message (a
--    new message on a record they follow, or a reply to their comment), and when they read it.
--    Written by the `portal.notify` job (lib/portal/notify.ts) only after it has read the message
--    as that contact through the portal's own read; read_at set by the contact's own action. It is
--    a base table (wl_app), never the portal's: the portal reads a notice only as two arrays on its
--    own copy of the comment (`portal_comment.told` / `.unread`, the contacts of the comment's
--    account), so a notice shows exactly while the comment does, and goes with it (ruling 80's
--    exact revocation, ruling 78's generations) by construction. The followers precedent (0060).
-- 2. "follow" becomes one of a board's client actions (set_board_portal; the board's settings).
--    Every board that let its clients follow keeps letting them: every portal board that isn't a
--    catalogue gets "follow" here (a catalogue takes no client action).

CREATE TABLE portal_notice (
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  comment_id    uuid NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  record_id     uuid NOT NULL,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  read_at       timestamptz,
  PRIMARY KEY (principal_id, comment_id)
);
CREATE INDEX portal_notice_comment_idx ON portal_notice (comment_id);
CREATE INDEX portal_notice_unread_idx ON portal_notice (principal_id, record_id) WHERE read_at IS NULL;

ALTER TABLE portal_notice ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON portal_notice TO wl_app USING (true) WITH CHECK (true);

-- portal_comment is read whole by wl_portal (0039), so these join its readable columns.
ALTER TABLE portal_comment ADD COLUMN told uuid[] NOT NULL DEFAULT '{}', ADD COLUMN unread uuid[] NOT NULL DEFAULT '{}';

ALTER TABLE board_portal DROP CONSTRAINT board_portal_client_actions_check;
ALTER TABLE board_portal ADD CONSTRAINT board_portal_client_actions_check
  CHECK (array_position(client_actions, NULL) IS NULL AND client_actions <@ ARRAY['comment','upload','approve','request','follow']::text[]);
UPDATE board_portal bp SET client_actions = array_append(bp.client_actions, 'follow')
FROM board b WHERE b.id = bp.board_id AND NOT b.is_reference AND NOT ('follow' = ANY(bp.client_actions));
UPDATE portal_board SET client_actions = array_append(client_actions, 'follow')
WHERE NOT reference AND NOT ('follow' = ANY(client_actions));
