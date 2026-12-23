-- Work layer — 0005: the record card (PRD C4): comments, files, followers and
-- notifications. Activity and field history read record_event /
-- record_event_field (0001); nothing here duplicates them.
--
-- Following never grants access (PRD §16 ruling 52): `follower` is only a
-- notification subscription, and nothing in the access decision reads it.

-- One comment per `commented` record_event (the activity feed joins on it).
CREATE TABLE comment (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  event_id      bigint NOT NULL UNIQUE REFERENCES record_event(id) ON DELETE CASCADE,
  author_id     uuid NOT NULL REFERENCES principal(id),
  body          text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  -- internal: staff only; client: also shown in the portal (Phase 4).
  visibility    text NOT NULL CHECK (visibility IN ('internal','client')),
  -- Mentioned principals who could read the record when it was posted.
  mentions      uuid[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX comment_record_idx ON comment (record_id, created_at, id);

-- File metadata; the bytes live in the object store under `storage_key`.
-- `field_id` is set when the file is a value of a file field, NULL for a card
-- attachment.
CREATE TABLE file (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id      uuid REFERENCES field(id),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  content_type  text NOT NULL,
  size_bytes    bigint NOT NULL CHECK (size_bytes > 0),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage_key   text NOT NULL UNIQUE,
  uploaded_by   uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX file_record_idx ON file (record_id, created_at, id);

CREATE TABLE follower (
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  principal_id  uuid NOT NULL REFERENCES principal(id),
  added_by      uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, principal_id)
);
CREATE INDEX follower_principal_idx ON follower (principal_id);

-- One notification per recipient per event, written only for recipients who
-- could read the record at the time, and re-checked when the inbox is read.
CREATE TABLE notification (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  recipient_id  uuid NOT NULL REFERENCES principal(id),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  event_id      bigint NOT NULL REFERENCES record_event(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed')),
  comment_id    uuid REFERENCES comment(id) ON DELETE CASCADE,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_id, event_id)
);
CREATE INDEX notification_inbox_idx ON notification (recipient_id, id);
