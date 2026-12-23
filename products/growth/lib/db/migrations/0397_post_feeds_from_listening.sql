-- Drafts from a feed (round A, the social composer, DESIGN 5.7 and 6.9, the feed half of step 9): a feed row is one of
-- listening's feeds, and goes with it (its drafts stay). When listening is not reading feeds, the composer's own sweep
-- reads the feeds that make drafts, with its own conditional request.
ALTER TABLE post_feeds ADD CONSTRAINT post_feeds_feed_id_fkey FOREIGN KEY (feed_id) REFERENCES listening_feeds(id) ON DELETE CASCADE;
ALTER TABLE post_feeds ADD COLUMN etag text;
ALTER TABLE post_feeds ADD COLUMN last_modified text;
ALTER TABLE post_feeds ADD COLUMN read_at timestamptz;
