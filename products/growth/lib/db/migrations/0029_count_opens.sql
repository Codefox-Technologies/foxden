-- Count opens (round B, B7 DESIGN 10 B; release 1's tracking): whether new campaigns carry the one-pixel image that
-- counts an open, apart from counting clicks. On, as every campaign was sent before; off, a send keeps its tracked links
-- and carries no pixel. A company that must not measure opens without consent turns it off (France's preset does).
ALTER TABLE instance_settings ADD COLUMN count_opens boolean NOT NULL DEFAULT true;
