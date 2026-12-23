-- Drafts from a feed (round A, the social composer; the review's S1b): the entries a read left for want of the day's
-- room, kept on the feed's row (each with its key, its publication date and what its draft needs under the feed's
-- switch), at most a week of the feed's drafts a day, so a read that finds the feed unchanged still offers them. They go
-- at 7 days old, when the feed is switched off or its rights forbid reuse, and with the row when the feed is removed.
ALTER TABLE post_feeds ADD COLUMN waiting jsonb NOT NULL DEFAULT '[]';
