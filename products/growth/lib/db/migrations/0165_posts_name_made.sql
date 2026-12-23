-- Whether Growth made a social post's name (find_records, lib/find/find.ts): true when the name came from the post's
-- own words (nobody named it, so `nameOf` took its first words; a feed's or the blog's draft named by a title its words
-- begin with), a duplicate's or a repeat's taken from its source. A made name is message text, so the search never
-- matches or answers it; a name a person typed is false, and is found. Kept as a fact, never read back from the text:
-- a made name outlives a change of the words, and a copy's or a repeat's name is never made again.
ALTER TABLE posts ADD COLUMN name_made boolean NOT NULL DEFAULT false;
-- Every post there is already counts as made: a made name that no longer matches its words cannot be told from a typed
-- one, and the rule is never to match message text. Growth is not launched, so all this costs is that an existing post
-- is not found by its name until someone names it again.
UPDATE posts SET name_made = true;
