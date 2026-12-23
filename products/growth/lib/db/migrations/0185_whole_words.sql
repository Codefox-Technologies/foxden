-- A customer's words are never cut (the review's finding 8; the owner's ruling 8): a testimonial holds a whole survey
-- comment (2,000 characters, the comment's own limit), and an answer Fennec refuses for good is set aside, its managers
-- told, instead of being sent again in front of every answer after it.
ALTER TABLE testimonials DROP CONSTRAINT testimonials_text_check;
ALTER TABLE testimonials ADD CONSTRAINT testimonials_text_check CHECK (length(btrim(text)) BETWEEN 1 AND 2000);
ALTER TABLE survey_answers ADD COLUMN fennec_set_aside_at timestamptz;
