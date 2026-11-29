-- Library, 0068: rooms an agent prepares (build phase release 7, item 6; ruling D8; design §12; lib/rooms/prepare.ts).
-- An agent (or any MCP caller) may choose a room's items, versions, order, gate and people, in a room that does
-- nothing until a person publishes it on screen: the door out stays a person's. Additive and self-contained: every
-- room made before this is a person's, not held, and behaves exactly as it did.
--
-- - `rooms.held`: true while the room does nothing, NULL otherwise (so every room before this stays unset). Every link of it answers as an unknown one, nothing is sent or
--   queued, no item is published (no `room_publications` row, no sent record, nothing told to Fennec) and no visit
--   is recorded. Only a room an MCP caller prepared is held (`prepared_by`, `prepared_as`), and only a person's
--   publish ends it (`published_at`, `published_by`, set together), once.
-- - `prepared_as`: `draft` where the caller may write in the space, `suggestion` where its type lets AI only
--   suggest (0049): the same held room, which a person accepts by publishing it.
-- - `room_planned_people`: who a held room is for, by name and address. They are not invitees: no token, no link,
--   nothing to copy or send. Publishing makes each of them an invitation of their own.
-- - `room_prepared_sessions`: what each AI session did to each room it prepared, so `revert_ai_session` undoes it
--   as one: the room as it stood before the session's first change (`before`, null when the session made it), as
--   it stood after its last (`after`), and `crossed` once someone else changed it between two of the session's
--   calls. A revert puts `before` back only while the room is still held and still as `after` left it.

ALTER TABLE rooms
  ADD COLUMN held         boolean CHECK (held IS NULL OR held),
  ADD COLUMN prepared_by  text,
  ADD COLUMN prepared_as  text CHECK (prepared_as IS NULL OR prepared_as IN ('draft', 'suggestion')),
  ADD COLUMN published_at timestamptz,
  ADD COLUMN published_by text,
  ADD FOREIGN KEY (organisation_id, prepared_by) REFERENCES users (organisation_id, id),
  ADD FOREIGN KEY (organisation_id, published_by) REFERENCES users (organisation_id, id),
  -- Each is written for NULL on purpose: every side is an IS [NOT] NULL, which is never NULL itself.
  ADD CONSTRAINT rooms_held_prepared CHECK (held IS NULL OR (prepared_by IS NOT NULL AND prepared_as IS NOT NULL)),
  ADD CONSTRAINT rooms_published_together CHECK ((published_at IS NULL) = (published_by IS NULL)),
  ADD CONSTRAINT rooms_published_not_held CHECK (held IS NULL OR published_at IS NULL);

CREATE TABLE room_planned_people (
  id              text PRIMARY KEY,                                        -- rpp_
  organisation_id text NOT NULL,
  room_id         text NOT NULL,
  position        integer NOT NULL CHECK (position >= 1),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email           text NOT NULL CHECK (length(email) BETWEEN 3 AND 320),
  company         text CHECK (company IS NULL OR length(company) BETWEEN 1 AND 120),
  role            text CHECK (role IS NULL OR length(role) BETWEEN 1 AND 80),
  planned_by      text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, email),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, planned_by) REFERENCES users (organisation_id, id)
);

CREATE TABLE room_prepared_sessions (
  organisation_id text NOT NULL,
  session_id      text NOT NULL CHECK (length(session_id) BETWEEN 1 AND 200),
  room_id         text NOT NULL,
  actor_id        text NOT NULL,
  made_room       boolean NOT NULL,
  before          jsonb,
  after           jsonb NOT NULL,
  crossed         boolean NOT NULL DEFAULT false,
  first_at        timestamptz NOT NULL DEFAULT now(),
  last_at         timestamptz NOT NULL DEFAULT now(),
  reverted_at     timestamptz,
  reverted_by     text,
  revert_outcome  text CHECK (revert_outcome IS NULL OR revert_outcome IN ('reverted', 'deleted')),
  PRIMARY KEY (organisation_id, session_id, room_id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, actor_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, reverted_by) REFERENCES users (organisation_id, id),
  -- A session that did not make the room kept how it stood before; one that made it had nothing before it.
  CONSTRAINT room_prepared_sessions_before CHECK (made_room OR before IS NOT NULL),
  CONSTRAINT room_prepared_sessions_reverted CHECK ((reverted_at IS NULL) = (revert_outcome IS NULL) AND (reverted_at IS NULL) = (reverted_by IS NULL))
);
CREATE INDEX room_prepared_sessions_room_idx ON room_prepared_sessions (room_id);
