-- A per-survey choice (the defaults pass, 5 Dec 2026): offer the "You may quote what I wrote" box only from a score up,
-- as testimonial tools ask promoters. NULL, the default, offers it to every score alike, as before.

ALTER TABLE surveys ADD COLUMN quote_from_score integer;
