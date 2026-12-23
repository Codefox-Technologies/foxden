-- Listening and the one inbox, step 1 (listening's DESIGN 4.1): what Growth listens for, the sources it reads, the
-- company's own accounts it reads, what it heard, the counts per day, the people it never collects again, and the
-- area's settings. Mirrored in lib/db/schema/listening.ts; the rules over these tables are lib/listening/.

-- What Growth listens for. Words, handles and addresses, per item; the company's own data, no person in it.
CREATE TABLE watch_items (
  id            text PRIMARY KEY,                     -- wch_...
  kind          text NOT NULL CHECK (kind IN ('company', 'product', 'rival', 'topic')),
  name          text NOT NULL,                        -- "Larkmoor Supply Co.", "Northbay Storage"
  terms         jsonb NOT NULL DEFAULT '[]',          -- [{ "t": "word"|"phrase"|"hashtag"|"domain"|"handle", "v": "Larkmoor", "network"?: "bluesky" }]
  exclude       jsonb NOT NULL DEFAULT '[]',          -- [{ "v": "Larkmoor Hotel" }]: a mention holding one never counts
  account_ids   text[] NOT NULL DEFAULT '{}',         -- company kind: the company's social accounts whose mentions count
  languages     text[] NOT NULL DEFAULT '{}',         -- ISO 639-1; empty: any
  sources       text[] NOT NULL DEFAULT '{}',         -- empty: every source that is on
  to_inbox      text NOT NULL DEFAULT 'all' CHECK (to_inbox IN ('all', 'unhappy', 'none')),
  state         text NOT NULL DEFAULT 'on' CHECK (state IN ('on', 'paused', 'archived')),
  position      smallint NOT NULL DEFAULT 0,          -- order within its kind on the page and in charts
  created_by    text REFERENCES users(id) ON DELETE SET NULL,
  updated_by    text REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per built-in source: whether it is on, its settings, where each search got to, and its state.
CREATE TABLE listening_sources (
  id               text PRIMARY KEY,                  -- 'bluesky' | 'mastodon' | 'hacker_news' | 'news' | 'feeds' | 'reddit' | 'provider:<slug>'
  kind             text NOT NULL DEFAULT 'pull' CHECK (kind IN ('pull', 'push')),  -- push: a data provider posts to Growth
  label            text NOT NULL,                     -- a provider's name as a manager typed it; the built-ins' come from code
  is_on            boolean NOT NULL DEFAULT false,
  config           jsonb NOT NULL DEFAULT '{}',       -- Mastodon { servers: [host] }; Reddit { username, subreddits: [], approved_by, at }; provider { terms_url, licence_by, at }
  credential_box   text,                              -- secretbox(JSON), AAD = id: Reddit's app secret and token; a provider's door secret
  keep_hours       integer,                           -- a source's own keeping rule where shorter than the setting (Reddit 48; a provider's terms)
  sends_to_ai      boolean NOT NULL DEFAULT true,     -- false: its words never go to the AI (Reddit always; a provider until a manager ticks it)
  cursors          jsonb NOT NULL DEFAULT '{}',       -- { "<term key>": { since, cursor } }: where each search got to
  every_minutes    smallint NOT NULL,                 -- how often it is read (from the source file; a manager cannot go below it)
  next_read_at     timestamptz,
  state            text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'needs_setup', 'slowed', 'failing', 'unreadable')),
  state_detail     text,                              -- the source's own words, trimmed, never a token
  slowed_until     timestamptz,                       -- a 429's Retry-After, or Growth's own pacing
  last_read_at     timestamptz,
  last_found       integer NOT NULL DEFAULT 0,
  calls_today      integer NOT NULL DEFAULT 0,        -- counted per UTC day, reset by the tick
  calls_day        date,
  changed_by       text REFERENCES users(id) ON DELETE SET NULL,
  changed_at       timestamptz
);
-- The built-ins, off until a manager turns them on, except the three that need nothing (listening's DECISIONS L3).
INSERT INTO listening_sources (id, label, is_on, every_minutes) VALUES
  ('bluesky', 'Bluesky', true, 15), ('hacker_news', 'Hacker News', true, 15), ('news', 'News', true, 30),
  ('mastodon', 'Mastodon', false, 15), ('feeds', 'Feeds', false, 30);
INSERT INTO listening_sources (id, label, is_on, every_minutes, keep_hours, sends_to_ai) VALUES ('reddit', 'Reddit', false, 15, 48, false);

-- An RSS or Atom feed a manager added.
CREATE TABLE listening_feeds (
  id             text PRIMARY KEY,                    -- lfd_...
  url            text NOT NULL UNIQUE,
  title          text NOT NULL DEFAULT '',
  etag           text,
  last_modified  text,
  state          text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'failing', 'not_a_feed')),
  state_detail   text,
  last_read_at   timestamptz,
  added_by       text REFERENCES users(id) ON DELETE SET NULL,
  added_at       timestamptz NOT NULL DEFAULT now()
);

-- Reading the company's own accounts (Social accounts): per account, whether it is read and where it got to.
CREATE TABLE listening_accounts (
  account_id     text PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
  is_on          boolean NOT NULL DEFAULT true,
  cursor         jsonb NOT NULL DEFAULT '{}',         -- Bluesky's and Mastodon's last notification id; LinkedIn's time range end; Meta's last comment time per post
  state          text NOT NULL DEFAULT 'ok' CHECK (state IN ('ok', 'needs_permission', 'cannot_read', 'failing')),
  state_detail   text,
  every_minutes  smallint NOT NULL DEFAULT 5,
  next_read_at   timestamptz,
  last_read_at   timestamptz
);

-- One thing heard. Personal data (words, a name, a handle) lives only here and goes by the rules in DESIGN 4.3.
CREATE TABLE mentions (
  id               text PRIMARY KEY,                  -- mnt_...
  source           text NOT NULL,                     -- a listening_sources id, or 'own' for the company's accounts
  network          text,                              -- for 'own' and Bluesky/Mastodon: the network
  kind             text NOT NULL CHECK (kind IN ('mention', 'comment', 'addressed', 'review')),
                                                      -- comment: on one of the company's posts; addressed: names one of its
                                                      -- accounts; review: the company's own review on a review site (step 14)
  remote_id        text NOT NULL,                     -- AT URI, status id, HN item id, Reddit fullname, comment URN or id, the article's URL key
  url              text NOT NULL,
  url_key          text,                              -- web items: the address normalised (scheme, host case, tracking parameters dropped)
  also_on          text[] NOT NULL DEFAULT '{}',      -- other sources that carried the same web item
  title            text,                              -- an article's or a thread's title
  words            text,                              -- what was written, at most 5,000 characters; NULL once swept or deleted at the source
  lang             text,
  author_name      text,
  author_handle    text,
  author_url       text,
  author_key       text,                              -- '<network or source>:<stable id>' (a DID, an account id, a username); NULL for an outlet
  outlet           text,                              -- a news site's or a feed's name (not a person)
  account_id       text REFERENCES social_accounts(id) ON DELETE SET NULL,  -- the company's account it was on or named
  post_id          text REFERENCES posts(id) ON DELETE SET NULL,            -- the company's post it comments on, when Growth made it
  parent           jsonb,                             -- what a comment answers: { remote_id, url, words?, author_name? } (words go with the sweep)
  thread_root      text,                              -- the remote id a reply must name as its root (Bluesky) or the post URN (LinkedIn)
  watch_item_ids   text[] NOT NULL DEFAULT '{}',
  matched          jsonb NOT NULL DEFAULT '[]',       -- [{ item, term }]: why it is here, said on screen
  reach            jsonb,                             -- what the source gave when heard, in its own names ({ likes: 4 }, { points: 12 })
  published_at     timestamptz,
  heard_at         timestamptz NOT NULL DEFAULT now(),
  -- the AI's reading and a person's
  mood             text CHECK (mood IN ('positive', 'neutral', 'negative', 'mixed', 'off_topic')),
  mood_about       text REFERENCES watch_items(id) ON DELETE SET NULL,
  mood_by          text CHECK (mood_by IN ('ai', 'person')),
  mood_ai          text,                              -- the AI's own answer, kept when a person changes it
  mood_set_by      text REFERENCES users(id) ON DELETE SET NULL,
  mood_at          timestamptz,
  read_run         text,                              -- the ljr_ run that read it
  sampled_out      boolean NOT NULL DEFAULT false,    -- left unread by the day's sample (DESIGN 7.4)
  -- the inbox
  in_inbox         boolean NOT NULL DEFAULT false,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dismissed')),
  assignee_id      text REFERENCES users(id) ON DELETE SET NULL,
  assigned_by      text REFERENCES users(id) ON DELETE SET NULL,
  assigned_at      timestamptz,
  done_by          text REFERENCES users(id) ON DELETE SET NULL,
  done_at          timestamptz,
  inbox_at         timestamptz,                       -- when it entered the inbox (the wait gauge counts from here)
  -- what was made of it
  fennec           jsonb,                             -- [{ kind: 'lead'|'note', lead_id?, contact_id, url, by, at }]: ids and addresses only
  idea_by          text REFERENCES users(id) ON DELETE SET NULL,
  idea_at          timestamptz,
  idea_note        text,
  idea_used_at     timestamptz,                       -- a studio draft was made from it
  quote_by         text REFERENCES users(id) ON DELETE SET NULL,
  quote_at         timestamptz,                       -- a person marked it "quote it, with a link" for the studio
  -- keeping
  words_until      timestamptz NOT NULL,              -- when words, names and handles go (DESIGN 4.3)
  name_until       timestamptz,                       -- shorter for an author name where a source says so (LinkedIn: 24 hours)
  deleted_at_source timestamptz,
  UNIQUE (source, remote_id)
);
CREATE UNIQUE INDEX mentions_url_key ON mentions (url_key) WHERE url_key IS NOT NULL;
-- One social post however many sources heard it (a Bluesky search and the company's own channel, two Mastodon servers):
-- its network's own id (a Bluesky AT URI, a Mastodon status uri) is unique within the network.
CREATE UNIQUE INDEX mentions_network_remote ON mentions (network, remote_id) WHERE network IS NOT NULL;
CREATE INDEX mentions_inbox_idx ON mentions (status, inbox_at) WHERE in_inbox;
CREATE INDEX mentions_assignee_idx ON mentions (assignee_id) WHERE in_inbox AND status = 'open';
CREATE INDEX mentions_heard_idx ON mentions (heard_at DESC, id DESC);
CREATE INDEX mentions_items_idx ON mentions USING gin (watch_item_ids);
CREATE INDEX mentions_unread_idx ON mentions (heard_at) WHERE mood IS NULL AND NOT sampled_out AND words IS NOT NULL;
CREATE INDEX mentions_sweep_idx ON mentions (words_until) WHERE words IS NOT NULL;
CREATE INDEX mentions_author_idx ON mentions (author_key) WHERE author_key IS NOT NULL;

-- Counts per day, per watch item and source: what share of voice and the trend read, kept with the item, no person in it.
CREATE TABLE mention_days (
  day            date NOT NULL,                       -- UTC
  watch_item_id  text NOT NULL REFERENCES watch_items(id) ON DELETE CASCADE,
  source         text NOT NULL,
  mentions       integer NOT NULL DEFAULT 0,
  positive       integer NOT NULL DEFAULT 0,
  neutral        integer NOT NULL DEFAULT 0,
  negative       integer NOT NULL DEFAULT 0,
  mixed          integer NOT NULL DEFAULT 0,
  off_topic      integer NOT NULL DEFAULT 0,
  read           integer NOT NULL DEFAULT 0,          -- how many had a mood (AI or person)
  set_by_person  integer NOT NULL DEFAULT 0,
  sampled        boolean NOT NULL DEFAULT false,      -- the day's reading was a sample
  PRIMARY KEY (day, watch_item_id, source)
);

-- People who asked to be forgotten (or should not be in the lists): never stored again.
CREATE TABLE listening_forgotten (
  author_key     text PRIMARY KEY,
  shown_as       text NOT NULL,                       -- "@builder.bsky.social on Bluesky": what a manager reads on the list
  forgotten_by   text REFERENCES users(id) ON DELETE SET NULL,
  forgotten_at   timestamptz NOT NULL DEFAULT now()
);

-- The area's settings, one row, made by the migration.
CREATE TABLE listening_settings (
  id                     text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  ai_on                  boolean NOT NULL DEFAULT true,
  ai_month_limit_micro   bigint NOT NULL DEFAULT 5000000,   -- 5.00 USD
  ai_daily_per_item      integer NOT NULL DEFAULT 200,      -- read at most this many a watch item a UTC day, then sample
  keep_days              smallint NOT NULL DEFAULT 365 CHECK (keep_days IN (0, 30, 90, 180, 365)),
  answer_by              text NOT NULL DEFAULT 'anyone' CHECK (answer_by IN ('anyone', 'managers')),
  reply_line_minutes     integer NOT NULL DEFAULT 240,
  breach_minutes         integer NOT NULL DEFAULT 1440,
  fennec_lead_source     text NOT NULL DEFAULT '',
  export_leave_out_who   boolean NOT NULL DEFAULT false,   -- the mentions export without words and authors
  authors_name_only      boolean NOT NULL DEFAULT false,   -- show nothing about an author but name and handle (no followers)
  updated_by             text REFERENCES users(id) ON DELETE SET NULL,
  updated_at             timestamptz NOT NULL DEFAULT now()
);
INSERT INTO listening_settings (id) VALUES ('default');
