-- Library, 0058: what a version was made from (build phase release 2, item 1; design §6.4, §10). Self-contained: one
-- new table and its index; no row changes.
--
-- `version_sources`: for a version a caller saved with `save_page`'s `made_from`, each page version it says it was
-- built from, in the order it named them. A table beside `versions`, never a column on it: a version never changes
-- once written (0001's immutability trigger), and a version's sources are named as it is made.
--
-- Like a render's provenance (0020, `renders`), a source is kept by its ids while they exist, and by the number and
-- title it had when it was named: a source page removed from the trash forgets its ids (`ON DELETE SET NULL`), and
-- the derived version still says what it was made from. `source_space_id` is the space the source was in when it was
-- named, kept so that a removed source is named only to a reader who can still read that space; a live source is
-- always judged by the space it is in now. A source version a move without its history deleted keeps its number.

CREATE TABLE version_sources (
  organisation_id    text NOT NULL REFERENCES organisations(id),
  version_id         text NOT NULL,
  position           integer NOT NULL CHECK (position >= 0),
  source_page_id     text,
  source_version_id  text,
  source_version     integer NOT NULL CHECK (source_version >= 1),
  source_title       text NOT NULL CHECK (length(source_title) BETWEEN 1 AND 200),
  source_space_id    text,
  PRIMARY KEY (version_id, position),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, source_page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (source_page_id),
  FOREIGN KEY (organisation_id, source_version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (source_version_id),
  FOREIGN KEY (organisation_id, source_space_id) REFERENCES spaces (organisation_id, id) ON DELETE SET NULL (source_space_id)
);
-- So removing a page from the trash finds the rows naming it as a source without reading the whole table.
CREATE INDEX version_sources_source_idx ON version_sources (source_page_id) WHERE source_page_id IS NOT NULL;
