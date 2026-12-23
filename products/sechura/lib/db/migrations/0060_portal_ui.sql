-- Lane PU (Phase 4, C26; PRD §6.10, §8.5, §10.5; rulings 42, 43, 52, 78, 79; O-48): the client
-- portal's pages and client actions. Five things the portal's write path and its pages need:
--
-- 1. A client's write is an ordinary domain command run as wl_app after authorizeClientAction,
--    with the client principal as its actor on the `portal` channel (lib/portal/actions). Its
--    record events say so.
-- 2. Files a client attaches to a comment (PRD §10.5 "upload … onto a client-visible comment"):
--    `file.comment_id`. A file sits in a file field, on a comment, or on the card itself, never
--    two of them. Every file's bytes live at `files/<id>` (attachFile, duplicate, the portable
--    import): the portal's download reads the bytes by that key and its metadata from the
--    projection, never the base table, so the key is made an invariant here.
-- 3. A client-visible comment's attachments in the projection (`portal_comment.files`: id, name,
--    type and size, as a file field's are).
-- 4. A board's bound request form (§10.5 "raise a request (via a bound form)"): which form view
--    of the board clients raise requests through (`board_portal.request_view_id`, set only by
--    `set_board_portal`, machine-forbidden), and what drawing it needs (`portal_board.request_form`:
--    the form's own words and its field ids, every one of them exposed on the board).
-- 5. `portal_approval` (O-48): the approvals that ask a client contact, projected per contact
--    like every other portal table: own account, live generation, read only by wl_portal.
--    `followers` on portal_record: the account's contacts who follow it (internal; a page reads
--    only whether the signed-in contact does).

-- 1 ────────────────────────────────────────────────────────────────────────
ALTER TABLE record_event DROP CONSTRAINT record_event_channel_check;
ALTER TABLE record_event ADD CONSTRAINT record_event_channel_check
  CHECK (channel IN ('ui','api_key','oauth','suite','agent','internal','automation','portal'));

-- 2 ────────────────────────────────────────────────────────────────────────
ALTER TABLE file ADD COLUMN comment_id uuid REFERENCES comment(id);
ALTER TABLE file ADD CONSTRAINT file_one_home CHECK (comment_id IS NULL OR field_id IS NULL);
ALTER TABLE file ADD CONSTRAINT file_storage_key_is_id CHECK (storage_key = 'files/' || id::text);
CREATE INDEX file_comment_idx ON file (comment_id) WHERE comment_id IS NOT NULL;

-- 3 ────────────────────────────────────────────────────────────────────────
ALTER TABLE portal_comment ADD COLUMN files jsonb NOT NULL DEFAULT '[]';

-- 4 ────────────────────────────────────────────────────────────────────────
ALTER TABLE board_portal ADD COLUMN request_view_id uuid REFERENCES board_view(id);
ALTER TABLE portal_board ADD COLUMN request_form jsonb;

-- 5 ────────────────────────────────────────────────────────────────────────
-- One row per approval, board generation and asked client contact: the approval's state, whether
-- this contact is awaited on its active step now, and the contact's own last vote. Nothing about
-- the policy, its steps or other approvers (CP decision 6). Written beside the record's own row at
-- the board's target generation (lib/portal/approvals.ts), so a rebuild hides it with the board.
CREATE TABLE portal_approval (
  approval_id          uuid NOT NULL REFERENCES approval(id) ON DELETE CASCADE,
  generation           integer NOT NULL,
  principal_id         uuid NOT NULL REFERENCES principal(id),
  record_id            uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  board_id             uuid NOT NULL REFERENCES board(id),
  workspace_id         uuid NOT NULL REFERENCES workspace(id),
  client_account_id    uuid NOT NULL REFERENCES client_account(id),
  approval_generation  integer NOT NULL,
  state                text NOT NULL CHECK (state IN ('open','approved','rejected','timed_out','cancelled')),
  awaiting             boolean NOT NULL,
  decision             text CHECK (decision IS NULL OR decision IN ('approve','reject')),
  decided_at           timestamptz,
  requested_at         timestamptz NOT NULL,
  due_at               timestamptz NOT NULL,
  resolved_at          timestamptz,
  PRIMARY KEY (approval_id, generation, principal_id)
);
CREATE INDEX portal_approval_record_idx ON portal_approval (record_id);
-- A record's approvals in any state (the projection reads them on every write of a portal record;
-- 0023 indexes only the open ones).
CREATE INDEX approval_record_idx ON approval (record_id);
CREATE INDEX portal_approval_board_idx ON portal_approval (board_id, generation);
CREATE INDEX portal_approval_principal_idx ON portal_approval (principal_id, client_account_id);

ALTER TABLE portal_record ADD COLUMN followers uuid[] NOT NULL DEFAULT '{}';

ALTER TABLE portal_approval ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON portal_approval TO wl_app USING (true) WITH CHECK (true);
-- Ruling 43: its own row, plus the one leaf lookup every account table makes.
CREATE POLICY portal_read ON portal_approval FOR SELECT TO wl_portal
  USING (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
         AND generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_approval.board_id));
GRANT SELECT ON portal_approval TO wl_portal;
-- portal_record's grant is column by column (0039); `followers` joins the readable columns, and
-- every other new column above is on a table wl_portal reads whole or never.
GRANT SELECT (followers) ON portal_record TO wl_portal;
