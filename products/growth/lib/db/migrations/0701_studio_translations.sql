-- The studio's translation drafts (round C's C4, step 2): a draft may be a page's, a blog post's or a campaign email's
-- words in another language (`language`), made from that page, post or campaign (`translated_from`, its kind and id),
-- for a person to read and use as the translation's draft. Neither column is ever set without the other.
ALTER TABLE studio_drafts ADD COLUMN language text CONSTRAINT studio_drafts_language_check CHECK (language ~ '^[a-z]{2}$');
ALTER TABLE studio_drafts ADD COLUMN translated_from jsonb;
ALTER TABLE studio_drafts ADD CONSTRAINT studio_drafts_translation_check CHECK ((language IS NULL) = (translated_from IS NULL));

-- Where such a draft goes: `translation`, the translation of its source into its language. Restated with every place
-- 0148 and 0151 allow (`lib/areas/migrations.ts`).
ALTER TABLE studio_drafts DROP CONSTRAINT studio_drafts_target_check;
ALTER TABLE studio_drafts
  ADD CONSTRAINT studio_drafts_target_check CHECK (target->>'place' IN ('campaign', 'journey_email', 'post', 'series_gap', 'page', 'page_block', 'blog_post', 'translation'));

-- The studio's caps count a translation as the model call it is (`translate`, with the drafts' own numbers). Restated
-- with every kind any other block added: 'helper' (0149), 'reply' (0248), and round B's foundation's 'summary',
-- 'outreach_line' and 'reply_sort' (0451), so a database that ran round B first keeps them.
ALTER TABLE studio_ai_calls DROP CONSTRAINT studio_ai_calls_kind_check;
ALTER TABLE studio_ai_calls
  ADD CONSTRAINT studio_ai_calls_kind_check CHECK (kind IN ('draft', 'subjects', 'picture', 'helper', 'reply', 'summary', 'outreach_line', 'reply_sort', 'translate'));
