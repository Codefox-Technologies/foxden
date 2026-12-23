-- Listening's AI reading (listening's DESIGN 7, STEPS step 7): what the AI read and what it cost. The monthly limit
-- counts from here: coalesce(cost_micro, estimate_micro) over the calendar month in UTC.
CREATE TABLE listening_ai_runs (
  id               text PRIMARY KEY,                  -- ljr_..., also the gateway request id: a run sent again bills once
  at               timestamptz NOT NULL DEFAULT now(),
  mentions         smallint NOT NULL,
  state            text NOT NULL CHECK (state IN ('asked', 'read', 'failed', 'refused')),
  cost_micro       bigint,                            -- Admin's own figure; NULL when it gave none (then the estimate below counts)
  estimate_micro   bigint NOT NULL,                   -- tokens sent and answered times the price Growth assumes (7.3)
  model            text,
  input_tokens     integer,
  output_tokens    integer,
  attempted_at     timestamptz                        -- set before each call to the gateway: a run once sent is never refused as unasked
);
CREATE INDEX listening_ai_runs_at_idx ON listening_ai_runs (at);

-- How many runs that ended without a reading a mention was in (a guard failure): tried once more, then left "Not read"
-- (DESIGN 7.2). A run the gateway refused before any model call does not count.
ALTER TABLE mentions ADD COLUMN ai_tries smallint NOT NULL DEFAULT 0;
