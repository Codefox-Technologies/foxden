-- What a series is about (studio-2, DESIGN 5.3), on social's own table. Numbered in social's block, after the table's own
-- 0163: studio-2's design put it at 0150 in the studio's block, which runs before the table exists.
-- The series' standing line ("One bay a week from a customer site: what we fitted and why"), read when the studio drafts
-- its empty weeks and by a routine that fills them, edited in the calendar's gaps drawer and through update_post_series.
ALTER TABLE post_series ADD COLUMN about text NOT NULL DEFAULT '' CONSTRAINT post_series_about_check CHECK (char_length(about) <= 600);
