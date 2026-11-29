-- 0039_document_archive: the Archive, a reversible way out of the documents list.
--
-- Delete stays the tombstone (deleted_at, spec §10) and cannot be undone from the dashboard. Archive is the step before
-- it: the row leaves the Documents and Templates lists, their counts, search and the API's lists, and Restore puts it
-- back by nulling the column. Nothing a counterparty holds changes: signing links, the verify page, the sealed PDF and
-- the hash chain resolve exactly as before. Refused while pending, like delete (lib/documents/service.ts).
--
--   documents.archived_at  when it was archived; null = in the lists
--   documents.archived_by  who archived it, for the archived page's note; null once that person is gone
ALTER TABLE documents
  ADD COLUMN archived_at timestamptz,
  ADD COLUMN archived_by text REFERENCES users(id) ON DELETE SET NULL;
