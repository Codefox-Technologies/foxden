-- Import posts from a file (round A, the social composer, DESIGN 5.6), and where a post came from:
-- { "kind": "import", "import": "pim_...", "key": "pim_...:7", "row": 7 }, { "kind": "feed", ... } and
-- { "kind": "blog_post", ... } (step 9). Null: written in Growth. One post per source key, so a job page run twice
-- makes each row once.
ALTER TABLE posts ADD COLUMN made_from jsonb;
CREATE UNIQUE INDEX posts_made_from_key ON posts ((made_from->>'kind'), (made_from->>'key')) WHERE made_from IS NOT NULL;

-- An import's read rows and their findings (the file itself is not kept): swept 7 days after reading, 90 after making.
CREATE TABLE post_imports (
  id text PRIMARY KEY,
  file_name text NOT NULL,
  -- Null: the company's posts; else that person's own.
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  account_ids text[] NOT NULL,
  zone text NOT NULL,
  plan_untimed boolean NOT NULL DEFAULT false,
  -- The read rows and their findings, at most 500.
  rows jsonb NOT NULL,
  -- The columns read and the ones not used, as the report says them.
  columns jsonb NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'read' CHECK (state IN ('read', 'making', 'made', 'failed')),
  made integer NOT NULL DEFAULT 0,
  read_by text REFERENCES users(id) ON DELETE SET NULL,
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  made_at timestamptz
);
