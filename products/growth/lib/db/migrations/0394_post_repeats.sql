-- Dated repeats (round A, the social composer, DESIGN 5.5): a set of dated posts a person approves at set-up, each a
-- post of its own; never a rule that makes a new post each cycle.
CREATE TABLE post_repeats (
  id text PRIMARY KEY,
  every text NOT NULL CHECK (every IN ('week', '2_weeks', '4_weeks', 'month', 'series')),
  times smallint NOT NULL CHECK (times BETWEEN 2 AND 12),
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  stopped_by text REFERENCES users(id) ON DELETE SET NULL,
  stopped_at timestamptz
);
ALTER TABLE posts ADD COLUMN repeat_id text REFERENCES post_repeats(id) ON DELETE SET NULL;
ALTER TABLE posts ADD COLUMN repeat_index smallint;
