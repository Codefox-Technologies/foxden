-- A person's record names the published posts that quote their words (lib/studio/person.ts). It read every published
-- post in the workspace each time a record was drawn (the B7 re-read, R-L2). A post's words as the quote gate reads them
-- (`wordsOf` in lib/feedback/testimonials.ts: decomposed, marks dropped, lower case, apostrophes gone), its text and every
-- network's version in one string, are indexed by trigram, so the record reads only the posts holding a word that every
-- run of the quote must pass through, and checks those runs in the app as before.

CREATE FUNCTION growth_post_words(body text, versions jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN replace(replace(lower(regexp_replace(normalize(body || ' ' || versions::text, NFKD), '[̀-ͯ]', '', 'g')), '''', ''), '’', '');

CREATE INDEX posts_words_trgm_idx ON posts USING gin (growth_post_words(text, versions) gin_trgm_ops);
