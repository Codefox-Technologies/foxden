-- How many of a watch's reads in a row found a change (round C's C5): a page that changes at every read (a date, a
-- counter, a rotating quote) says so on the watch, with what to do about it (an ignore text). Any read that finds
-- nothing changed starts it again at 0.
ALTER TABLE page_watches
  ADD COLUMN changes_in_a_row smallint NOT NULL DEFAULT 0 CONSTRAINT page_watches_changes_in_a_row_check CHECK (changes_in_a_row >= 0);
