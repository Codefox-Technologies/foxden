-- Library, 0045: answers in the room (the rooms redesign, its plan's §7; products/library/docs/visits.md).
-- Additive: no existing row is rewritten, and every question stays unanswered until someone answers it.
--
-- 1. **A question answered, or marked answered.** `room_questions.answered_at` and `answered_by` (set together):
--    replied to here, or marked answered by someone who answered it another way.
-- 2. **`room_replies`.** What the room's people wrote back, each mailed to the person who asked (no link, the
--    answer alone) and shown to them on the item they asked about, and to nobody else in the room. A reply goes
--    with its question, so a visit's retention takes both and nothing about retention changes.

-- ── 1. Answered ─────────────────────────────────────────────────────────────────────────────────

ALTER TABLE room_questions
  ADD COLUMN answered_at timestamptz,
  ADD COLUMN answered_by text,
  ADD CONSTRAINT room_questions_answered_by_whom CHECK ((answered_at IS NULL) = (answered_by IS NULL)),
  ADD CONSTRAINT room_questions_answered_by_fk FOREIGN KEY (organisation_id, answered_by) REFERENCES users (organisation_id, id);

-- ── 2. Replies ──────────────────────────────────────────────────────────────────────────────────

CREATE TABLE room_replies (
  id                  text PRIMARY KEY,                             -- rrp_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  question_id         text NOT NULL,
  author_id           text NOT NULL,
  body                text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, question_id) REFERENCES room_questions (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, author_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX room_replies_question_idx ON room_replies (question_id, created_at);
