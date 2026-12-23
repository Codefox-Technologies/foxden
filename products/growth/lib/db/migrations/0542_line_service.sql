-- The posting service a line's first send went through (the review of 6 Dec 2026, H1). A line whose account now
-- sits under another service (the company switched, and added the same account again from the new one) is never
-- sent again by Growth: the first service may have it, so it is not known, and a person decides.
ALTER TABLE post_targets ADD COLUMN service text;
