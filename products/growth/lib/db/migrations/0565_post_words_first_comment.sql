-- A person's record reads a published post's words as round A's release gate reads them (`postTexts` in
-- lib/social/release.ts): its text, every network's version, the signatures it carries and its first comment. The words
-- index of 0564 held the text and the versions only, so a quote only in a first comment was never listed. The index now
-- holds the first comment too; a signature is an account's (one row each, `post_snippets`) and is read there.

CREATE FUNCTION growth_post_words(body text, versions jsonb, first_comment jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN growth_post_words(body || ' ' || coalesce(first_comment::text, ''), versions);

DROP INDEX posts_words_trgm_idx;
CREATE INDEX posts_words_trgm_idx ON posts USING gin (growth_post_words(text, versions, first_comment) gin_trgm_ops);
