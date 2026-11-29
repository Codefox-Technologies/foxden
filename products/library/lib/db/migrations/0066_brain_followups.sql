-- Library, 0066: follow-up drafts (build phase release 7, B5; docs/brain.md). When a reader finishes a room's items
-- or asks a question in it, the brain drafts a reply from the room's own items, as the room showed them to that
-- reader, citing each page and version it used. **Library never sends it**: a person edits it and sends it (an answer
-- through the room's own answer, a follow-up from their own mail), or discards it. Self-contained and additive: one
-- new table, referencing rooms, invitees, questions, visits and users, and one CHECK widened; no row is rewritten.
--
-- 1. `brain_followups`: one row per draft, readable only by the room's people (its owner and the people who may edit
--    pages in its space, `roomFor`). `draft` is what the brain wrote; `body` what a person sent, so how much they
--    changed is read from the two. `points` holds each point of the draft with its citations (the room item, the page,
--    the version the room showed and the quote), `answers` the questions its points answer. Each draft goes with the
--    record it was drawn from: its question, or its visit, which a room's retention removes (0024). One run makes at
--    most one draft (`run_id`), and a question has at most one draft waiting.
-- 2. `brain_items.kind` gains `draft`: what a follow-up run made. A later migration that widens this CHECK again must
--    keep `draft` in it.

CREATE TABLE brain_followups (
  id               text PRIMARY KEY,                                   -- bfu_
  organisation_id  text NOT NULL,
  room_id          text NOT NULL,
  invitee_id       text NOT NULL,
  -- What made it: a question asked, a visit that finished the room's items, or a room's person asking.
  trigger          text NOT NULL CHECK (trigger IN ('question','finished','asked')),
  question_id      text REFERENCES room_questions (id) ON DELETE CASCADE,
  visit_id         text REFERENCES visits (id) ON DELETE CASCADE,
  -- The run that wrote it (lib/brain/runs.ts); no foreign key, so a draft outlives the run log's days.
  run_id           text NOT NULL UNIQUE,
  state            text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','sent','discarded')),
  draft            text NOT NULL CHECK (length(draft) BETWEEN 1 AND 4000),
  body             text CHECK (body IS NULL OR length(body) BETWEEN 1 AND 4000),
  points           jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(points) = 'array'),
  answers          text[] NOT NULL DEFAULT '{}',
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_at       timestamptz,
  decided_by       text,
  -- How a person sent it: as the room's answer to its question (`reply_id`, 0045), or from their own mail.
  sent_via         text CHECK (sent_via IS NULL OR sent_via IN ('answer','mail')),
  reply_id         text REFERENCES room_replies (id) ON DELETE SET NULL,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, decided_by) REFERENCES users (organisation_id, id),
  -- Each written to hold for NULL on purpose: trigger and state are never NULL, and IS [NOT] NULL is never NULL.
  CONSTRAINT brain_followups_drawn_from CHECK (question_id IS NOT NULL OR visit_id IS NOT NULL),
  CONSTRAINT brain_followups_question_has_one CHECK (trigger <> 'question' OR question_id IS NOT NULL),
  CONSTRAINT brain_followups_finished_has_visit CHECK (trigger <> 'finished' OR visit_id IS NOT NULL),
  CONSTRAINT brain_followups_decided_when CHECK ((state = 'draft') = (decided_at IS NULL)),
  CONSTRAINT brain_followups_decided_by CHECK ((decided_at IS NULL) = (decided_by IS NULL)),
  CONSTRAINT brain_followups_sent_how CHECK ((state = 'sent') = (sent_via IS NOT NULL)),
  CONSTRAINT brain_followups_sent_body CHECK ((state = 'sent') = (body IS NOT NULL)),
  CONSTRAINT brain_followups_answer_has_question CHECK (sent_via IS DISTINCT FROM 'answer' OR question_id IS NOT NULL)
);
CREATE UNIQUE INDEX brain_followups_one_waiting_idx ON brain_followups (question_id) WHERE state = 'draft' AND question_id IS NOT NULL;
CREATE INDEX brain_followups_room_idx ON brain_followups (room_id, created_at DESC);
CREATE INDEX brain_followups_invitee_idx ON brain_followups (invitee_id, created_at DESC);

ALTER TABLE brain_items DROP CONSTRAINT brain_items_kind_check;
ALTER TABLE brain_items ADD CONSTRAINT brain_items_kind_check CHECK (kind IN ('version','proposal','page-proposal','comment','notice','purge','trash','draft'));
