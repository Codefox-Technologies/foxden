-- Emails in several languages (round C's C4, step 5). A campaign's translation is a row beside it, never a campaign:
-- one per language, its own subject and email, a draft until a person marks it ready (`ready`, who and when). A
-- campaign freezes its ready translations with everything else when it starts, and each reader gets their own
-- language's frozen email where one rode, else the base. A tool may write one; only a person readies it.
CREATE TABLE campaign_translations (
  id text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  language text NOT NULL CONSTRAINT campaign_translations_language_check CHECK (language ~ '^[a-z]{2}$'),
  subject text NOT NULL DEFAULT '',
  document jsonb NOT NULL,
  state text NOT NULL DEFAULT 'draft' CONSTRAINT campaign_translations_state_check CHECK (state IN ('draft', 'ready')),
  readied_by text REFERENCES users(id) ON DELETE SET NULL,
  readied_at timestamptz,
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_by_tool boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_translations_ready_check CHECK ((state = 'ready') = (readied_at IS NOT NULL))
);
CREATE UNIQUE INDEX campaign_translations_language_key ON campaign_translations (campaign_id, language);

-- The words around the company's name and address under every email, in each language (the languages area's): why
-- the reader gets it, and the unsubscribe link's words. The default language starts with Growth's own English words; a
-- language with no row borrows the default's until someone writes its own. The name and the address are never here:
-- an address is what it is in every language.
CREATE TABLE footer_words (
  language text PRIMARY KEY CONSTRAINT footer_words_language_check CHECK (language ~ '^[a-z]{2}$'),
  why text NOT NULL,
  unsubscribe_label text NOT NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO footer_words (language, why, unsubscribe_label)
SELECT code, 'You are getting this email because you signed up for news from us.', 'Unsubscribe' FROM company_languages WHERE is_default;
