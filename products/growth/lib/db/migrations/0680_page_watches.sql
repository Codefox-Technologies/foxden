-- Watched pages (round C's C5, DESIGN 4 and 10): a public page, or one CSS selector's part of it, read at an interval of
-- hours, its text kept when it changes, and the people and destinations told. robots.txt is read and obeyed (its verdict
-- kept on the watch, read again at most once a day a host); nothing here holds a person's data.
CREATE TABLE page_watches (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  url text NOT NULL CHECK (char_length(url) <= 2000 AND url LIKE 'https://%'),
  host text NOT NULL,
  selector text CHECK (selector IS NULL OR char_length(selector) BETWEEN 1 AND 300),
  every text NOT NULL DEFAULT '1d' CHECK (every IN ('6h', '12h', '1d', '1w')),
  ignore_texts text[] NOT NULL DEFAULT '{}' CHECK (cardinality(ignore_texts) <= 10),
  tell jsonb NOT NULL DEFAULT '{"managers": true, "people": []}',
  state text NOT NULL DEFAULT 'watching' CHECK (state IN ('watching', 'paused', 'refused', 'failing', 'archived')),
  state_note text,
  robots_at timestamptz,
  robots_allowed boolean,
  etag text,
  last_modified text,
  -- What is compared changed (the ignore texts): the next read is a new starting point, never an alert.
  rebase boolean NOT NULL DEFAULT false,
  last_checked_at timestamptz,
  last_changed_at timestamptz,
  last_fired_at timestamptz,
  last_version integer NOT NULL DEFAULT 0,
  failures smallint NOT NULL DEFAULT 0,
  next_check_at timestamptz NOT NULL DEFAULT now(),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX page_watches_due_idx ON page_watches (next_check_at) WHERE state = 'watching';
CREATE INDEX page_watches_host_idx ON page_watches (host, last_checked_at);
CREATE INDEX page_watches_list_idx ON page_watches (created_at DESC, id) WHERE state <> 'archived';

-- Each text a watch kept: its first read (the starting point, never an alert) and each change after it. A read that
-- found the same text, a 304 or a failure writes none (the watch says when it last read and why it failed). Past
-- 20,000 words or 200 KB the text is not kept, only its hash.
CREATE TABLE page_watch_versions (
  watch_id text NOT NULL REFERENCES page_watches(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version >= 1),
  fetched_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('baseline', 'changed')),
  text text CHECK (text IS NULL OR octet_length(text) <= 204800),
  sha256 text NOT NULL,
  words integer NOT NULL,
  words_changed integer,
  PRIMARY KEY (watch_id, version)
);
CREATE INDEX page_watch_versions_fetched_idx ON page_watch_versions (fetched_at);

-- The Slack, Teams and webhook destinations a watch also posts to (both cascade, as an alert rule's do).
CREATE TABLE page_watch_destinations (
  watch_id text NOT NULL REFERENCES page_watches(id) ON DELETE CASCADE,
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  PRIMARY KEY (watch_id, destination_id)
);
CREATE INDEX page_watch_destinations_destination_idx ON page_watch_destinations (destination_id);

-- Who posts through a destination gains 'watching'. Restated with every value round B's 0450 added (outgoing events'
-- 'event', analytics' 'report' and 'website_alert', surveys' 'survey' and 'signup'), so a database that ran round B
-- first keeps them (`lib/areas/migrations.ts`).
ALTER TABLE destination_posts DROP CONSTRAINT destination_posts_source_check;
ALTER TABLE destination_posts
  ADD CONSTRAINT destination_posts_source_check CHECK (source IN ('test', 'alert', 'journey', 'event', 'report', 'website_alert', 'survey', 'signup', 'watching'));
