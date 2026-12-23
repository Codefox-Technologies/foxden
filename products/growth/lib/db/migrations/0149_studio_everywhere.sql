-- Studio everywhere (studio-2, DESIGN 5.2): the studio's other tables learn the new kinds.
--
-- studio_ai_calls: a helper (fitting a post to a network, a page's title and description) has its own cap, 60 an hour
-- and 200 a day per person, beside drafts, subject lines and pictures.
ALTER TABLE studio_ai_calls DROP CONSTRAINT studio_ai_calls_kind_check;
ALTER TABLE studio_ai_calls ADD CONSTRAINT studio_ai_calls_kind_check CHECK (kind IN ('draft', 'subjects', 'picture', 'helper'));

-- The voice's hashtags ("Hashtags we use"): the only hashtags a post draft may carry besides those in its brief, the
-- person's own words and its series' posts. At most 20, each # and up to 40 letters, digits or underscores (checked in
-- code, as the voice's other lists are).
ALTER TABLE brand_voice_versions ADD COLUMN hashtags text[] NOT NULL DEFAULT '{}';

-- Whether a picture made with AI says so at the end of its description (its alt text). On by default; a manager turns
-- it off. The mark in the file is written either way.
ALTER TABLE studio_settings ADD COLUMN say_ai_pictures boolean NOT NULL DEFAULT true;

-- What a routine makes, and where: a post for some accounts ({ account_ids }) or for a series' next empty week
-- ({ series_id }), a page with a form ({ form_id }) or none, an email (no place). Every routine before this made emails.
ALTER TABLE studio_routines
  ADD COLUMN makes text NOT NULL DEFAULT 'email' CONSTRAINT studio_routines_makes_check CHECK (makes IN ('email', 'post', 'page')),
  ADD COLUMN place jsonb;
