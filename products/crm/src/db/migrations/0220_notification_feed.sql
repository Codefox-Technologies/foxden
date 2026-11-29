-- The bell's feed: every notice Fennec sends as a push is also a row here for
-- each person it names, read in the app whether or not their browser takes
-- pushes. A notice with a tag replaces that person's unread row with the same
-- tag (the partial unique index the upsert targets), as it replaces the
-- pop-up on their device.
CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text,
  title text NOT NULL,
  body text,
  href text,
  tag text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at);

CREATE UNIQUE INDEX IF NOT EXISTS notifications_unread_tag_key
  ON notifications (user_id, tag)
  WHERE read_at IS NULL AND tag IS NOT NULL;
