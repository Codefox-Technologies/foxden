-- Feeds to draft campaigns (round A, A1 DESIGN 11, with the owner's defaults ruling of 5 Dec, E6): the company's blog,
-- or a feed's address, read on a schedule into draft campaigns, each item or a digest. Only ever drafts: nothing here
-- sends. By default an item brings what the feed itself publishes (its content and a picture where it carries one);
-- `item_content` 'short' keeps a feed to its titles, links and 300 characters.
CREATE TABLE email_feeds (
  id              text PRIMARY KEY,
  name            text NOT NULL CONSTRAINT email_feeds_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  source          text NOT NULL CONSTRAINT email_feeds_source_check CHECK (source IN ('blog', 'address')),
  url             text CONSTRAINT email_feeds_url_length CHECK (char_length(url) <= 2000),
  feed_title      text NOT NULL DEFAULT '',
  mode            text NOT NULL CONSTRAINT email_feeds_mode_check CHECK (mode IN ('each', 'digest')),
  every           text CONSTRAINT email_feeds_every_check CHECK (every IN ('day', 'week')),
  weekday         smallint CONSTRAINT email_feeds_weekday_check CHECK (weekday BETWEEN 0 AND 6),
  hour            smallint CONSTRAINT email_feeds_hour_check CHECK (hour BETWEEN 0 AND 23),
  time_zone       text,
  item_content    text NOT NULL DEFAULT 'full' CONSTRAINT email_feeds_item_content_check CHECK (item_content IN ('full', 'short')),
  template_id     text REFERENCES templates(id) ON DELETE SET NULL,
  topic_id        text NOT NULL REFERENCES topics(id),
  audience        text NOT NULL DEFAULT 'topic' CONSTRAINT email_feeds_audience_check CHECK (audience IN ('topic', 'segment')),
  segment_id      text REFERENCES segments(id),
  sender_id       text REFERENCES senders(id),
  subject         text NOT NULL DEFAULT '' CONSTRAINT email_feeds_subject_check CHECK (char_length(subject) <= 200),
  intro           text NOT NULL DEFAULT '' CONSTRAINT email_feeds_intro_check CHECK (char_length(intro) <= 600),
  max_items       smallint NOT NULL DEFAULT 6 CONSTRAINT email_feeds_max_items_check CHECK (max_items BETWEEN 1 AND 20),
  state           text NOT NULL DEFAULT 'on' CONSTRAINT email_feeds_state_check CHECK (state IN ('on', 'paused', 'failing')),
  state_detail    text,
  fails_in_row    integer NOT NULL DEFAULT 0,
  etag            text,
  last_modified   text,
  blog_after      jsonb,
  last_read_at    timestamptz,
  next_read_at    timestamptz NOT NULL DEFAULT now(),
  next_digest_at  timestamptz,
  created_by      text REFERENCES users(id) ON DELETE SET NULL,
  updated_by      text REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  archived_at     timestamptz,
  CONSTRAINT email_feeds_url CHECK ((source = 'address') = (url IS NOT NULL)),
  CONSTRAINT email_feeds_digest CHECK (mode = 'each' OR (every IS NOT NULL AND hour IS NOT NULL AND time_zone IS NOT NULL)),
  CONSTRAINT email_feeds_segment CHECK ((audience = 'segment') = (segment_id IS NOT NULL))
);
CREATE INDEX email_feeds_due_idx ON email_feeds (next_read_at) WHERE archived_at IS NULL AND state <> 'paused';
CREATE INDEX email_feeds_digest_idx ON email_feeds (next_digest_at) WHERE archived_at IS NULL AND state <> 'paused' AND mode = 'digest';

-- What a feed has seen: each item once, by the entry's id or link (a blog post's id). Its content is the feed's own,
-- cleaned before it is kept; its picture an https address the feed named, or an image Growth keeps (a post's cover).
CREATE TABLE email_feed_items (
  feed_id       text NOT NULL REFERENCES email_feeds(id) ON DELETE CASCADE,
  item_key      text NOT NULL CONSTRAINT email_feed_items_key_check CHECK (char_length(item_key) <= 500),
  title         text NOT NULL CONSTRAINT email_feed_items_title_check CHECK (char_length(title) <= 300),
  link          text NOT NULL CONSTRAINT email_feed_items_link_check CHECK (char_length(link) <= 2000),
  summary       text NOT NULL DEFAULT '' CONSTRAINT email_feed_items_summary_check CHECK (char_length(summary) <= 300),
  content       text CONSTRAINT email_feed_items_content_check CHECK (char_length(content) <= 60000),
  image         text CONSTRAINT email_feed_items_image_check CHECK (char_length(image) <= 2000),
  image_alt     text CONSTRAINT email_feed_items_image_alt_check CHECK (char_length(image_alt) <= 300),
  published_at  timestamptz,
  seen_at       timestamptz NOT NULL DEFAULT now(),
  state         text NOT NULL CONSTRAINT email_feed_items_state_check CHECK (state IN ('before', 'waiting', 'drafted', 'unusable')),
  campaign_id   text REFERENCES campaigns(id),
  PRIMARY KEY (feed_id, item_key)
);
CREATE INDEX email_feed_items_waiting_idx ON email_feed_items (feed_id, seen_at) WHERE state = 'waiting';

ALTER TABLE campaigns ADD COLUMN feed_id text REFERENCES email_feeds(id);
CREATE INDEX campaigns_feed_idx ON campaigns (feed_id, state) WHERE feed_id IS NOT NULL;
