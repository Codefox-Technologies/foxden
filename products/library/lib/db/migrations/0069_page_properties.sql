-- Library, 0069: a page's front matter properties in the search index, for `search` and `list_pages` to filter by
-- (build phase release 5, item 3, entities as properties; design §13.1; lib/doc/front-matter.ts `propertyIndex`,
-- lib/search/index.ts). Self-contained and additive: one column on page_search (0006) and its index; no row is
-- rewritten here.
--
-- `properties`: each key of the indexed version's front matter, in lower case, to its values as text in lower case
-- (`{"type": ["company"], "aliases": ["northwind traders"]}`), written with the rest of the page's index row by
-- every new version. '{}' is a version with none, or a file's. NULL is a row this migration found, indexed before it:
-- the extractor's sweep reads those pages' latest versions once and fills them (`indexMissingProperties`), and until
-- then a filter by property passes them over, as it passes over a page that has no such property.

ALTER TABLE page_search ADD COLUMN properties jsonb;
CREATE INDEX page_search_properties_idx ON page_search USING gin (properties jsonb_path_ops) WHERE properties IS NOT NULL;
CREATE INDEX page_search_properties_missing_idx ON page_search (organisation_id) WHERE properties IS NULL;
