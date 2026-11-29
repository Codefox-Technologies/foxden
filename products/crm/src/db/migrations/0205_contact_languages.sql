-- A contact's language is a list (the configuration plan's Deferred list,
-- PLAT-15; Corwin, 25 Oct): rows of option_list_items, edited with "Edit list..."
-- beside the language on a person's page (lead or contact), and over MCP with
-- list_picklists / set_picklist_option. It was the `language` enum (ar, fr,
-- en), so a team selling in German or Portuguese could not record it.
--
-- contacts.preferred_language becomes text held to the list by a foreign key,
-- as 0175 did for a partner's kind: a key an admin adds is a value a person can
-- hold, and a key nobody listed cannot be written. ar, fr and en stay the keys,
-- so the website webhook's senders, update_contact and every stored row keep
-- working, and the column keeps its default, en. The three are written on every
-- database, as 0175 wrote its product rows: they are what any running instance
-- accepts today, and the default needs en on the list.
--
-- The `language` enum stays for email_templates.language, a template's own
-- language, which this does not touch.
--
-- Rewrites contacts (a few thousand rows on Codefox's copy) under the
-- lock_timeout. Rollback means rolling back the image AND this migration
-- together: the old image writes the enum and reads ar, fr and en only. To undo
-- on a test database: drop contacts_language_on_list and language_list, ALTER
-- the column back to the enum (USING preferred_language::language, after moving
-- any other key to en), restore the default, DELETE the list's rows and drop
-- the value from the list check.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'option_list_items_list_check' AND conrelid = 'option_list_items'::regclass;
  IF position('''language''' IN def) = 0 THEN
    ALTER TABLE option_list_items DROP CONSTRAINT option_list_items_list_check;
    EXECUTE 'ALTER TABLE option_list_items ADD CONSTRAINT option_list_items_list_check '
      || replace(def, '::text])', '::text, ''language''::text])');
  END IF;
END $$;

INSERT INTO option_list_items (list, key, label, position) VALUES
  ('language', 'en', 'English', 1),
  ('language', 'fr', 'French', 2),
  ('language', 'ar', 'Arabic', 3)
ON CONFLICT (list, key) DO NOTHING;

ALTER TABLE contacts ALTER COLUMN preferred_language DROP DEFAULT;
ALTER TABLE contacts ALTER COLUMN preferred_language TYPE text USING preferred_language::text;
ALTER TABLE contacts ALTER COLUMN preferred_language SET DEFAULT 'en';
ALTER TABLE contacts ADD COLUMN language_list text NOT NULL GENERATED ALWAYS AS ('language') STORED;
ALTER TABLE contacts
  ADD CONSTRAINT contacts_language_on_list FOREIGN KEY (language_list, preferred_language) REFERENCES option_list_items (list, key);
