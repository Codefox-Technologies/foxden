-- The company's languages (round C's C4, step 1): one default and the others it turned on, each a two-letter ISO 639-1
-- code from the list Growth knows (lib/languages/codes.ts), at most eight. A new install, and every install before this,
-- starts in English alone, as Growth always was: translations exist only once a person turns another language on.
CREATE TABLE company_languages (
  code text PRIMARY KEY CONSTRAINT company_languages_code_check CHECK (code ~ '^[a-z]{2}$'),
  is_default boolean NOT NULL DEFAULT false,
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX company_languages_one_default_key ON company_languages (is_default) WHERE is_default;
INSERT INTO company_languages (code, is_default) VALUES ('en', true);

-- A contact's own language: what they, a sign-up from a translated page or post, a person, a tool or an import said.
-- Null is the company's default, never a guess from a name, an address or a mail domain.
ALTER TABLE contacts ADD COLUMN language text CONSTRAINT contacts_language_check CHECK (language ~ '^[a-z]{2}$');
