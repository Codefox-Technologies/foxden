-- The blog's end of every post may be a guide (lib/blog/blog.ts): blog.end_guide_id names one of the guides (0284).
-- The blog's own migration (0281) made the column before the guides' table existed; its foreign key is added here, now
-- that both are in. Guides are archived, never deleted, so nothing cascades.

ALTER TABLE blog ADD CONSTRAINT blog_end_guide_id_fkey FOREIGN KEY (end_guide_id) REFERENCES guides(id);
