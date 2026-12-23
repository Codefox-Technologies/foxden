-- Blog posts in several languages (round C's C4, step 4), the shape pages took in 0702: every post is written in one
-- language (the company's default for each there is now), and a translation is a post of its own (its own address,
-- versions, held changes and results) that names the post it translates. One per language in a group, never a
-- translation's translation (the code refuses that first). The blog's categories are one set for every language.
ALTER TABLE blog_posts ADD COLUMN language text NOT NULL DEFAULT 'en' CONSTRAINT blog_posts_language_check CHECK (language ~ '^[a-z]{2}$');
UPDATE blog_posts SET language = d.code FROM company_languages d WHERE d.is_default AND blog_posts.language <> d.code;
ALTER TABLE blog_posts ADD COLUMN translation_of text REFERENCES blog_posts(id) ON DELETE CASCADE CONSTRAINT blog_posts_translation_self_check CHECK (translation_of <> id);
CREATE UNIQUE INDEX blog_posts_translation_language_key ON blog_posts (translation_of, language) WHERE translation_of IS NOT NULL;
