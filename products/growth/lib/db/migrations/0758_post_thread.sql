-- A post that is a thread: the parts after the first (the post's own words and pictures are part 1), in order, each with
-- its own text and pictures. Empty for a post of one part.
ALTER TABLE posts ADD COLUMN thread jsonb NOT NULL DEFAULT '[]'::jsonb;
-- A thread's words are found by the same search as the post's own (lib/studio/person.ts).
CREATE INDEX posts_thread_words_trgm_idx ON posts USING gin (growth_post_words(thread::text, '{}'::jsonb) gin_trgm_ops) WHERE thread <> '[]'::jsonb;
