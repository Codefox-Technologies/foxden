-- Library, 0040: Ask's log (design §13.2; products/library/docs/ask.md). Self-contained: it references
-- organisations and users, and nothing another phase 4 stream adds.
--
-- One row per question asked: who asked, in which space (null: every space they can read), when, how it ended,
-- which tiers it used, which versions were sent to the model and which of them the answer cited, and the
-- gateway's token and latency figures. It holds NO question and NO answer text, by the founder's ruling of
-- 2 Nov 2026 (question 7): the conversation lives in the reader's panel until they save it as a page. So a
-- purge has nothing to rewrite here, and the version ids are ids only (no foreign key: a version removed
-- later leaves its id behind, naming nothing).
--
-- A row is written as the ask starts (`working`), under a lock on the asker, so the per-minute limit
-- (`LIBRARY_ASK_PER_MINUTE`) counts asks still in flight; it is finished with the outcome. `saved_page_id` is
-- the page "Save as a page" made of the answer, so saving twice opens the same page. Rows older than
-- `LIBRARY_ASK_LOG_DAYS` are removed as new ones are written (lib/ask/log.ts).

CREATE TABLE ask_answers (
  id                  text PRIMARY KEY,
  organisation_id     text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  asker_id            text NOT NULL,
  space_id            text,
  asked_at            timestamptz NOT NULL DEFAULT now(),
  outcome             text NOT NULL CHECK (outcome IN ('working','answered','nothing','limited','unavailable')),
  follow_up           boolean NOT NULL DEFAULT false,
  tiers               text[] NOT NULL DEFAULT '{}' CHECK (tiers <@ ARRAY['fast','best']::text[]),
  sent_version_ids    text[] NOT NULL DEFAULT '{}',
  cited_version_ids   text[] NOT NULL DEFAULT '{}',
  input_tokens        integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens       integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  latency_ms          integer NOT NULL DEFAULT 0 CHECK (latency_ms >= 0),
  saved_page_id       text,
  FOREIGN KEY (organisation_id, asker_id) REFERENCES users (organisation_id, id),
  -- An answer cites only what it was sent.
  CONSTRAINT ask_answers_cites_what_was_sent CHECK (cited_version_ids <@ sent_version_ids)
);

CREATE INDEX ask_answers_asker_idx ON ask_answers (organisation_id, asker_id, asked_at);
CREATE INDEX ask_answers_asked_idx ON ask_answers (organisation_id, asked_at);
