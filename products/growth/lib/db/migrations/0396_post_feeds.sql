-- A source of post drafts (round A, the social composer, DESIGN 5.7): the company's blog now, one of listening's feeds
-- with the feed half (which adds the reference to listening_feeds). A draft never goes by itself.
CREATE TABLE post_feeds (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('blog', 'feed')),
  feed_id text UNIQUE,
  is_on boolean NOT NULL DEFAULT false,
  account_ids text[] NOT NULL DEFAULT '{}',
  words_before text NOT NULL DEFAULT '' CHECK (char_length(words_before) <= 100),
  per_day smallint NOT NULL DEFAULT 3 CHECK (per_day BETWEEN 1 AND 10),
  -- Plan each draft at the next free posting time of its accounts.
  plan boolean NOT NULL DEFAULT true,
  -- The defaults ruling (row E6): by default a draft carries what the source itself publishes, cut to each network's
  -- limit; on, only its title, its link and 300 characters.
  short_only boolean NOT NULL DEFAULT false,
  -- Nothing published before this is drafted (set when switched on).
  seen_since timestamptz,
  last_made_at timestamptz,
  made integer NOT NULL DEFAULT 0,
  -- Why the last one made no draft (no account left), said on the settings row; null when it made one.
  last_note text,
  set_by text REFERENCES users(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'feed') = (feed_id IS NOT NULL))
);
CREATE UNIQUE INDEX post_feeds_blog_key ON post_feeds (kind) WHERE kind = 'blog';
