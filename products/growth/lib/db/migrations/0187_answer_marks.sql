-- Review gating through a tag or a topic (the review's finding 9; the owner's ruling 9): a tag added, or a topic
-- subscribed, in bulk to people picked by their survey answers is remembered as made from answers, and the gating check
-- treats any audience that uses it as chosen by answers. Growth cannot see why a mark is given; it can remember where
-- one came from. One row per tag or topic, the first time it was so made.
CREATE TABLE answer_marks (
  kind text NOT NULL CONSTRAINT answer_marks_kind_check CHECK (kind IN ('tag', 'topic')),
  -- The tag as written, or the topic's id.
  key text NOT NULL,
  -- The segment the people were picked from.
  segment_id text REFERENCES segments(id) ON DELETE SET NULL,
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, key)
);
