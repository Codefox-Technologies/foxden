-- 0045_document_source_ref: the record in another suite app a document was made for.
--
-- Fennec creates a document from a template for a deal and now says so in the request (`source`). Only the
-- reference is kept, never an address: the "Open in Fennec" link is built from the configured Fennec origin
-- when the document page is drawn (`lib/library/links.ts`).
--
--   documents.source_app   the suite app ('fennec'); null when the document was not made for a record.
--   documents.source_kind  the kind of record ('deal').
--   documents.source_id    that record's id.
--
-- Nullable, no backfill: a document made before this has no reference and shows no link.
ALTER TABLE documents ADD COLUMN source_app text;
ALTER TABLE documents ADD COLUMN source_kind text;
ALTER TABLE documents ADD COLUMN source_id text;
