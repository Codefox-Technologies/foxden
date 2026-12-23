-- Sechura Work — 0032: richer updates on the record card (OSS-compare gap 4).
--
-- A comment ("update") gains a one-level reply thread, an edit marker and a
-- soft delete; reactions from a fixed set; one pinned update per record; and
-- a "last opened" time per person per record for seen-by. Every change to an
-- existing update (edit, delete, checklist tick, pin, unpin, reaction) writes
-- one `comment_changed` record event, so live frames, write hooks and history
-- fire as for any other record write. `comment_change` says what the event
-- was and, for a change of the text, holds the text BEFORE it (the edit
-- history admins can read).
--
-- Everything inherits the record's read access: none of these tables is read
-- by the access decision, and every read goes through the record first.

-- ── threads, edits, deletes ─────────────────────────────────────────────────
ALTER TABLE comment ADD COLUMN parent_id uuid REFERENCES comment(id) ON DELETE CASCADE;
ALTER TABLE comment ADD COLUMN edited_at timestamptz;
ALTER TABLE comment ADD COLUMN deleted_at timestamptz;
ALTER TABLE comment ADD COLUMN deleted_by uuid REFERENCES principal(id);
ALTER TABLE comment ADD CONSTRAINT comment_parent_not_self CHECK (parent_id IS NULL OR parent_id <> id);
ALTER TABLE comment ADD CONSTRAINT comment_deleted_shape CHECK ((deleted_at IS NULL) = (deleted_by IS NULL));
CREATE INDEX comment_parent_idx ON comment (parent_id, created_at, id) WHERE parent_id IS NOT NULL;

ALTER TABLE record_event DROP CONSTRAINT record_event_kind_check;
ALTER TABLE record_event ADD CONSTRAINT record_event_kind_check CHECK (kind IN ('created','updated','stage_changed','moved_board',
  'archived','restored','linked','unlinked','reparented','commented','converted','time_logged','comment_changed'));

CREATE TABLE comment_change (
  event_id     bigint PRIMARY KEY REFERENCES record_event(id) ON DELETE CASCADE,
  comment_id   uuid NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  action       text NOT NULL CHECK (action IN ('edited','deleted','ticked','pinned','unpinned','reacted')),
  -- The text before an edit, a tick or a delete; NULL for the others.
  before_body  text,
  CONSTRAINT comment_change_body_shape CHECK ((action IN ('edited','deleted','ticked')) = (before_body IS NOT NULL))
);
CREATE INDEX comment_change_comment_idx ON comment_change (comment_id, event_id);

-- ── reactions: a fixed set, so there is nothing to moderate ────────────────
CREATE TABLE comment_reaction (
  comment_id    uuid NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  principal_id  uuid NOT NULL REFERENCES principal(id),
  emoji         text NOT NULL CHECK (emoji IN ('thumbs_up','heart','party','laugh','wow','sad','eyes','done')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, principal_id, emoji)
);

-- ── one pinned update per record; a new pin replaces the old ───────────────
CREATE TABLE comment_pin (
  record_id   uuid PRIMARY KEY REFERENCES record_index(id) ON DELETE CASCADE,
  comment_id  uuid NOT NULL UNIQUE REFERENCES comment(id) ON DELETE CASCADE,
  pinned_by   uuid NOT NULL REFERENCES principal(id),
  pinned_at   timestamptz NOT NULL DEFAULT now()
);

-- ── seen-by: the last time each person opened the record's card ────────────
CREATE TABLE record_seen (
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  principal_id  uuid NOT NULL REFERENCES principal(id),
  seen_at       timestamptz NOT NULL,
  PRIMARY KEY (record_id, principal_id)
);

-- ── notifications: a reply tells the update's author and the thread ────────
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed','automation','approval','reply'));

-- ── the monday importer's flattened replies become real threads ────────────
-- Before this migration the importer posted each monday reply as a top-level
-- comment straight after its update, prefixed "↳ " (a long one split into
-- "(k/n) " parts, only the first part mapped). Imported comments only (cause
-- `import`): each one whose nearest mapped comment at or before it is a
-- REPLY becomes a reply to the nearest mapped UPDATE before that, and loses
-- its "↳ " marker. Idempotent; a function so the test suite can re-run it.
CREATE FUNCTION sechura_thread_monday_replies() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  WITH m AS (
    SELECT c.id, c.record_id, c.event_id, mp.kind
    FROM monday_import_map mp JOIN comment c ON c.id = mp.target_id AND c.workspace_id = mp.workspace_id
    WHERE mp.kind IN ('update', 'reply') AND c.parent_id IS NULL
  ),
  cand AS (
    SELECT c.id, c.record_id, h.kind AS head_kind, h.event_id AS head_event
    FROM comment c
    JOIN record_event e ON e.id = c.event_id AND e.cause = 'import'
    CROSS JOIN LATERAL (
      SELECT m.kind, m.event_id FROM m WHERE m.record_id = c.record_id AND m.event_id <= c.event_id
      ORDER BY m.event_id DESC LIMIT 1) h
    WHERE c.parent_id IS NULL AND c.record_id IN (SELECT record_id FROM m)
  ),
  threaded AS (
    SELECT cand.id, (SELECT m.id FROM m WHERE m.record_id = cand.record_id AND m.kind = 'update' AND m.event_id < cand.head_event
                     ORDER BY m.event_id DESC LIMIT 1) AS parent
    FROM cand WHERE cand.head_kind = 'reply'
  )
  UPDATE comment c SET parent_id = t.parent, body = regexp_replace(c.body, '^(\(\d+/\d+\) )?↳ ', '\1')
  FROM threaded t WHERE c.id = t.id AND t.parent IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

SELECT sechura_thread_monday_replies();
