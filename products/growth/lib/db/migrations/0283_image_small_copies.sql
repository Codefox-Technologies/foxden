-- A picture's small copy (lib/design/images.ts): 640 pixels wide, made at upload for a picture wider than that (and
-- once, by the images.small_copies job, for one uploaded before), under a random name of its own and served by the
-- same public route. The blog's cards draw it on a phone; emails and pages keep the whole picture.
ALTER TABLE images ADD COLUMN small_name text;
-- The public route reads a picture by either name; a picture with no copy holds none (nulls never clash).
CREATE UNIQUE INDEX images_small_name_key ON images (small_name);
