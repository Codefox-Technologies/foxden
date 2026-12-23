-- Which alerts a post to a destination carries (round A, the small wins; the re-read's L1): a destination taken off an
-- alert rule takes that rule's alerts out of the posts already drawn for it and not sent yet, and drops a post that held
-- only theirs. Empty for every other post (a test, a journey's step).
ALTER TABLE destination_posts ADD COLUMN alert_ids text[] NOT NULL DEFAULT '{}';
