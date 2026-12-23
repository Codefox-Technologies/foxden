-- Drafts from a feed (round A, the social composer; the review's L-a): an entry its feed gives no date is dated by when
-- this feed's reads first saw it, kept here by its key while the feed still lists it, so a feed that dates nothing
-- still makes drafts, held to its drafts a day and the 7-day cut by that date.
ALTER TABLE post_feeds ADD COLUMN first_seen jsonb NOT NULL DEFAULT '{}';
