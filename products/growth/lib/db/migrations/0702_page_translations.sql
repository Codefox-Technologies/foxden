-- Pages in several languages (round C's C4, step 3). Every page is written in one language: the company's default
-- when it was made (each page there is now, read from 0700's default), or the one its translation is in. A translation
-- is a page of its own (its own address, versions, holds and results) that names the page it translates
-- (`translation_of`); a page that names none is a base. One translation per language in a group, never a translation
-- of a translation (the code refuses that, with its sentence, before this index would). A base's translations go with
-- it only when the base itself is deleted, which nothing does: archiving is what a person does, and leaves them.
ALTER TABLE pages ADD COLUMN language text NOT NULL DEFAULT 'en' CONSTRAINT pages_language_check CHECK (language ~ '^[a-z]{2}$');
UPDATE pages SET language = d.code FROM company_languages d WHERE d.is_default AND pages.language <> d.code;
ALTER TABLE pages ADD COLUMN translation_of text REFERENCES pages(id) ON DELETE CASCADE CONSTRAINT pages_translation_self_check CHECK (translation_of <> id);
CREATE UNIQUE INDEX pages_translation_language_key ON pages (translation_of, language) WHERE translation_of IS NOT NULL;
