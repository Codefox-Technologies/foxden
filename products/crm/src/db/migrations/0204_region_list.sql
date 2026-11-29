-- Regions are a list (the configuration plan's Deferred list, PLAT-18; Corwin,
-- 25 Oct): rows of option_list_items, edited with "Edit list..." beside the
-- region picker on every record's form, and over MCP with list_picklists /
-- set_picklist_option. The region was free text with no list behind it, so
-- every form took any spelling.
--
-- A region's key is its words as records hold them ("South Africa"), never a
-- slug, so no record is rewritten. A value not on the list stays on its record
-- and shows as stored.
--
-- An instance with data (a brand exists) gets the regions its records use
-- today, those held by at least two records (leads, contacts, companies,
-- opportunities, partners, partnership leads), so a one-off spelling or a
-- scraped headline is not offered to everyone; the rest stay on their records,
-- off the list. Spellings that differ only in case are one region, under the
-- most used. Ordered by how many records hold each. A fresh install writes
-- nothing: an empty list leaves the field free text, as before.
--
-- The list check grows by one value, added to whatever the constraint holds
-- when this runs, as 0192 did. The key check (a slug of 40 at most) holds for
-- every other list; a region's key is 1 to 60 characters with no edge spaces,
-- the label's own limit.
--
-- To undo on a test database: DELETE FROM option_list_items WHERE list =
-- 'region', drop the value from the list check and put back the plain key
-- check; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
  WHERE conname = 'option_list_items_list_check' AND conrelid = 'option_list_items'::regclass;
  IF position('''region''' IN def) = 0 THEN
    ALTER TABLE option_list_items DROP CONSTRAINT option_list_items_list_check;
    EXECUTE 'ALTER TABLE option_list_items ADD CONSTRAINT option_list_items_list_check '
      || replace(def, '::text])', '::text, ''region''::text])');
  END IF;
END $$;

ALTER TABLE option_list_items
  DROP CONSTRAINT option_list_items_key_check,
  ADD CONSTRAINT option_list_items_key_check CHECK (
    CASE WHEN list = 'region' THEN key = btrim(key) AND length(key) BETWEEN 1 AND 60
    ELSE key ~ '^[a-z0-9][a-z0-9_]{0,39}$' END
  );

WITH held AS (
  SELECT trim(location) AS words FROM leads
  UNION ALL SELECT trim(location) FROM contacts
  UNION ALL SELECT trim(location) FROM companies
  UNION ALL SELECT trim(location) FROM deals
  UNION ALL SELECT trim(location) FROM partners
  UNION ALL SELECT trim(location) FROM partner_leads
),
spelt AS (
  SELECT words, count(*) AS n FROM held
  WHERE words <> '' AND length(words) <= 60
  GROUP BY words
),
regions AS (
  SELECT DISTINCT ON (lower(words)) words, sum(n) OVER (PARTITION BY lower(words)) AS total
  FROM spelt
  ORDER BY lower(words), n DESC, words
)
INSERT INTO option_list_items (list, key, label, position)
SELECT 'region', words, words, row_number() OVER (ORDER BY total DESC, words)
FROM regions
WHERE total >= 2 AND EXISTS (SELECT 1 FROM brands)
ON CONFLICT (list, key) DO NOTHING;
