-- The people the ten-times guard counted when it paused an audience (review 2, M1): a person who can manage Growth
-- accepts exactly that size on the audience's page, and Resume then sends them without the guard pausing it again for
-- the same change. Null while it is not guarded.
ALTER TABLE ad_audiences ADD COLUMN guarded_count integer;
