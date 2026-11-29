-- Library, 0078: one page per document (H8; lib/pages/renditions.ts). A file page may be marked a rendition of a doc:
-- the same document in another format, its PDF or its Word copy. Search answers the doc once and says it is also
-- there as a PDF; lint and the graph do not count the rendition as a page of its own; the doc's page and the file's
-- name each other. Self-contained and additive: one nullable column on pages, its foreign key, two checks and an
-- index. No row is written here: every page stays unmarked until an importer marks a page it makes, or a person or an
-- agent with the edit right marks one (`mark_rendition`), so nothing an install already holds changes by upgrading.
--
-- `rendition_of`: the doc this file page is another format of, in the same organisation. Only a file is one
-- (`pages_rendition_is_a_file`), never its own. Its doc being purged from the trash clears it, as 0029's
-- `other_cut_page_id` is cleared. That the doc is a doc, in the same space (so whoever reads one reads the other), is
-- checked where a page is marked; every read checks the reader's rights on both pages again.

ALTER TABLE pages ADD COLUMN rendition_of text;
ALTER TABLE pages ADD CONSTRAINT pages_rendition_of_fk
  FOREIGN KEY (organisation_id, rendition_of) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (rendition_of);
ALTER TABLE pages ADD CONSTRAINT pages_not_own_rendition CHECK (rendition_of IS NULL OR rendition_of <> id);
ALTER TABLE pages ADD CONSTRAINT pages_rendition_is_a_file CHECK (rendition_of IS NULL OR kind = 'file');
CREATE INDEX pages_rendition_of_idx ON pages (rendition_of) WHERE rendition_of IS NOT NULL;
