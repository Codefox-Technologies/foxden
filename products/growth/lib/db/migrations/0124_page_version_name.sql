-- Pages (review): what a visitor or a link card sees changes only by a publish. A version keeps the page's name as it
-- was when the version was made, and the browser title and link card read it from there (`lib/pages/render.ts`), so a
-- rename of a live page changes nothing public until the next publish. Kept as made, like the rest of a version.

ALTER TABLE page_versions ADD COLUMN name text;
UPDATE page_versions v SET name = p.name FROM pages p WHERE p.id = v.page_id;
ALTER TABLE page_versions ALTER COLUMN name SET NOT NULL;

CREATE OR REPLACE FUNCTION page_versions_keep_what_was_made() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.page_id IS DISTINCT FROM OLD.page_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.document IS DISTINCT FROM OLD.document OR NEW.form_ids IS DISTINCT FROM OLD.form_ids
     OR NEW.name IS DISTINCT FROM OLD.name THEN
    RAISE EXCEPTION 'a page version is kept as it was made';
  END IF;
  RETURN NEW;
END $$;
