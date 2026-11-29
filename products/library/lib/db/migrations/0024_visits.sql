-- Library, 0024: visits, questions and the inbox (docs/2026-10-30-library-design.md §9, §11.5, §11.6,
-- §16.7; products/library/docs/visits.md). A room tells its owner who read what, for how long, and when to
-- follow up. The counting rules are the old data room's, ported unchanged (lib/rooms/visits/track.ts), so
-- numbers from before and after the move compare.
--
-- 1. **`visits`.** One per visit: which invitation, when it started, when it was last heard from, the
--    beat clamp's own watermark (only beats move it), the leaving beacon, when it ended, where it started
--    and where the reader was last, a coarse browser family (never an IP address, never the user agent),
--    the seconds counted, when it passed the room's threshold and counted as an open, when its progress
--    was last written to the inbox, and why nothing about it went outward, if nothing did.
-- 2. **`visit_items`.** Per visit and item: the version of the cut it saw last, which cut, the seconds,
--    how far down it read, first and last time. `item_key` is the room item's id, or `_home` for a room
--    home that has no home item; the item's own row may go (a page removed for good), the record stays.
-- 3. **`visit_pages`.** Per visit, item and part: a PDF's page number, an artifact's section, or a doc's
--    section (a heading of the first or second level, as the old room split a document).
-- 4. **`room_questions`.** A question a visitor sends, on an item and a part of it, kept with its visit.
-- 5. **`room_events.visit_id`.** The log's rows that belong to a visit (it began, an item was opened, a
--    download, a question, it ended) go with it when the room's retention removes it.
-- 6. **A room's alerts.** Which kinds it sends its owner (a first open, someone reading now, a question),
--    and a Slack channel, used only while the operator has set a bot token (lib/config/env.ts).
-- 7. **`notifications`** and **`notification_choices`.** The inbox (§9): one row per thing a person is
--    told, kept once per `dedupe_key`, and each person's choices per topic (inbox, email). A row about a
--    visit or a question goes when that visit or question does.
-- 8. **An invitee seen before alerts existed counts as alerted**, as the old room's own migration did, so
--    nobody is announced as opening a room for the first time when they did so long ago.

CREATE TABLE visits (
  id                  text PRIMARY KEY,                             -- vis_ (an imported old room's visit keeps its s_ id)
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  invitee_id          text NOT NULL,
  started_at          timestamptz NOT NULL,
  last_beat_at        timestamptz NOT NULL,                         -- last heard from: an open, a beat or a question
  last_counted_at     timestamptz NOT NULL,                         -- the beat clamp's watermark: only beats move it
  leaving_at          timestamptz,                                  -- the leaving beacon, while nothing came after it
  ended_at            timestamptz,
  first_item          text CHECK (length(first_item) BETWEEN 1 AND 64),
  last_item           text CHECK (length(last_item) BETWEEN 1 AND 64),
  last_part           text CHECK (length(last_part) BETWEEN 1 AND 200),
  browser             text NOT NULL CHECK (length(browser) BETWEEN 1 AND 40),
  seconds             integer NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  opened_at           timestamptz,                                  -- when it passed the room's threshold
  progress_at         timestamptz,                                  -- its progress last written to the inbox
  quiet               text CHECK (length(quiet) BETWEEN 1 AND 200), -- why nothing about it went outward
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX visits_room_idx ON visits (room_id, started_at DESC);
CREATE INDEX visits_invitee_idx ON visits (invitee_id, last_beat_at DESC);
CREATE INDEX visits_open_idx ON visits (last_beat_at) WHERE ended_at IS NULL;

CREATE TABLE visit_items (
  organisation_id     text NOT NULL,
  visit_id            text NOT NULL,
  item_key            text NOT NULL CHECK (length(item_key) BETWEEN 1 AND 64),
  item_id             text,
  version             integer,
  cut                 text CHECK (cut IN ('open','locked')),
  seconds             integer NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  max_depth           real NOT NULL DEFAULT 0 CHECK (max_depth BETWEEN 0 AND 1),
  first_at            timestamptz NOT NULL,
  last_at             timestamptz NOT NULL,
  PRIMARY KEY (visit_id, item_key),
  UNIQUE (organisation_id, visit_id, item_key),
  FOREIGN KEY (organisation_id, visit_id) REFERENCES visits (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, item_id) REFERENCES room_items (organisation_id, id) ON DELETE SET NULL (item_id)
);
CREATE INDEX visit_items_item_idx ON visit_items (item_id) WHERE item_id IS NOT NULL;

CREATE TABLE visit_pages (
  organisation_id     text NOT NULL,
  visit_id            text NOT NULL,
  item_key            text NOT NULL,
  part                text NOT NULL CHECK (length(part) BETWEEN 1 AND 200),
  seconds             integer NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  PRIMARY KEY (visit_id, item_key, part),
  FOREIGN KEY (organisation_id, visit_id, item_key) REFERENCES visit_items (organisation_id, visit_id, item_key) ON DELETE CASCADE
);

CREATE TABLE room_questions (
  id                  text PRIMARY KEY,                             -- rqn_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  invitee_id          text NOT NULL,
  visit_id            text,
  item_key            text NOT NULL CHECK (length(item_key) BETWEEN 1 AND 64),
  item_id             text,
  part                text CHECK (length(part) BETWEEN 1 AND 200),
  body                text NOT NULL CHECK (length(body) BETWEEN 1 AND 2000),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, visit_id) REFERENCES visits (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, item_id) REFERENCES room_items (organisation_id, id) ON DELETE SET NULL (item_id)
);
CREATE INDEX room_questions_room_idx ON room_questions (room_id, created_at DESC);
CREATE INDEX room_questions_invitee_idx ON room_questions (invitee_id, created_at DESC);

ALTER TABLE room_events
  ADD COLUMN visit_id text,
  ADD FOREIGN KEY (organisation_id, visit_id) REFERENCES visits (organisation_id, id) ON DELETE CASCADE;
CREATE INDEX room_events_visit_idx ON room_events (visit_id) WHERE visit_id IS NOT NULL;

ALTER TABLE rooms
  ADD COLUMN alert_kinds text[] NOT NULL DEFAULT '{opened,reading,question}',
  ADD COLUMN slack_channel text,
  ADD CONSTRAINT rooms_alert_kinds_known CHECK (alert_kinds <@ ARRAY['opened','reading','question']::text[]),
  ADD CONSTRAINT rooms_slack_channel_shape CHECK (slack_channel ~ '^#?[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$');

CREATE TABLE notifications (
  id                  text PRIMARY KEY,                             -- ntf_
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  kind                text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9.-]{0,59}$'),
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  body                text CHECK (length(body) <= 2000),
  href                text NOT NULL CHECK (href ~ '^/' AND length(href) <= 500),
  actor_name          text CHECK (length(actor_name) BETWEEN 1 AND 120),
  context             text CHECK (length(context) BETWEEN 1 AND 200),
  room_id             text,
  visit_id            text,
  question_id         text,
  dedupe_key          text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 200),
  read_at             timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, user_id, dedupe_key),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, visit_id) REFERENCES visits (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, question_id) REFERENCES room_questions (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_visit_idx ON notifications (visit_id) WHERE visit_id IS NOT NULL;

CREATE TABLE notification_choices (
  organisation_id     text NOT NULL,
  user_id             text NOT NULL,
  topic               text NOT NULL CHECK (topic IN ('room')),
  inbox               boolean NOT NULL DEFAULT true,
  email               boolean NOT NULL DEFAULT true,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, user_id, topic),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id) ON DELETE CASCADE
);

UPDATE invitees SET alerted_at = first_seen_at WHERE alerted_at IS NULL AND first_seen_at IS NOT NULL;
