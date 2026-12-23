-- The ready translations a person released with a campaign that goes later (round C's languages, the review's H2): a
-- scheduled campaign, or one released now that waits for Fennec. Its start freezes these, the words as they were at the
-- release, never the rows as they stand at its time. Null for a campaign released to go now, and for every one before.
ALTER TABLE campaigns ADD COLUMN released_translations jsonb;
