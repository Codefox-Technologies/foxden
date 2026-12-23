-- Notes between members on a post (round A, the social composer, DESIGN 5.4): never published. The post's asks and
-- send-backs are written here too (kind ask, sent_back), so the thread is the post's story.
CREATE TABLE post_notes (
  id text PRIMARY KEY,
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'ask', 'sent_back')),
  -- Null once the person is gone: "A former member".
  author_id text REFERENCES users(id) ON DELETE SET NULL,
  by_agent boolean NOT NULL DEFAULT false,
  -- At most 2,000 characters.
  words text NOT NULL,
  -- The people mentioned (user ids), at most 10.
  mentions text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz
);
CREATE INDEX post_notes_post_idx ON post_notes (post_id, created_at);
