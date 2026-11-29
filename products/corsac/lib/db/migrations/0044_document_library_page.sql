-- 0044_document_library_page: the Vulpes Library page a signed document was filed as.
--
-- Filing (0035) sends the sealed PDF to Library, which answers with the page it became. The answer was logged
-- and dropped, so the document page had nothing to link back to. Only the page id is kept, never the address:
-- the link is built from the configured Library origin when it is drawn (`lib/library/links.ts`).
--
--   documents.library_page_id  Library's page id for the filed copy; null until a filing is taken.
--
-- Nullable, no backfill: a document filed before this has no id and shows no link.
ALTER TABLE documents ADD COLUMN library_page_id text;
