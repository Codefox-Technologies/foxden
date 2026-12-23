-- Round B's surveys and site capture (B4, DESIGN 10 and 16 E; lib/feedback/summary.ts): a survey's written answers
-- read by AI into themes. Growth counts each theme and keeps the answers' ids, never the words the model wrote as a
-- quote. One row per ask (its request id, billed once); the last ten per survey are kept.

CREATE TABLE survey_summaries (
  id text PRIMARY KEY,
  survey_id text NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  question_key text CONSTRAINT survey_summaries_question_key_check CHECK (char_length(question_key) <= 64),
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL CONSTRAINT survey_summaries_state_check CHECK (state IN ('asked', 'done', 'failed')),
  answer_count integer NOT NULL DEFAULT 0,
  themes jsonb,
  overall text CONSTRAINT survey_summaries_overall_check CHECK (char_length(overall) <= 400),
  -- Whether the screen took something out of what the model wrote (an address, a number, a link): the card says so.
  cut boolean NOT NULL DEFAULT false,
  failure text CONSTRAINT survey_summaries_failure_check CHECK (char_length(failure) <= 300),
  request_id text NOT NULL CONSTRAINT survey_summaries_request_id_check CHECK (char_length(request_id) BETWEEN 1 AND 120),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  done_at timestamptz,
  cost_micro bigint,
  CONSTRAINT survey_summaries_one_per_ask UNIQUE (asked_by, request_id)
);
CREATE INDEX survey_summaries_survey_idx ON survey_summaries (survey_id, asked_at DESC);
