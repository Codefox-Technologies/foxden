-- 0030_bulk_batches: send one template to many people, one separate document
-- per row.
--
-- A batch is the receipt for one "Bulk send": which template, who asked, how
-- many rows were accepted, and which of them could not be sent. The documents
-- themselves are ordinary documents (created and sent through the same service
-- calls a single send uses, one durable `bulk.send` job per row), so progress is
-- derived from them rather than counted twice:
--
--   sent       count(documents where bulk_batch_id = batch and sent_at is set)
--   completed  count(documents where bulk_batch_id = batch and completed_at is set)
--   failed     bulk_batches.failed_count (a row that never became a document has
--              nothing else to count), with the reason per row in `failures`.
--
--   bulk_batches.total_count    rows accepted at confirm, fixed for the batch.
--   bulk_batches.failures       [{ row, error }], appended once per row.
--   documents.bulk_batch_id     which batch a document came from (NULL: none).
--   documents.bulk_row          the row's position in the batch. Unique with the
--                               batch, so a job that crashed after its document
--                               committed and runs again finds that document
--                               instead of creating a second one.
--
-- Existing documents stay NULL on both. Nothing here is evidence: the batch is
-- authoring state, and each document's hash chain is exactly a single send's.
CREATE TABLE bulk_batches (
  id text PRIMARY KEY,
  template_id text NOT NULL,
  title text NOT NULL,
  created_by text REFERENCES users(id),
  total_count integer NOT NULL,
  failed_count integer NOT NULL DEFAULT 0,
  failures jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bulk_batches_created_by_idx ON bulk_batches (created_by);

ALTER TABLE documents ADD COLUMN bulk_batch_id text REFERENCES bulk_batches(id);
ALTER TABLE documents ADD COLUMN bulk_row integer;
CREATE UNIQUE INDEX documents_bulk_row_uniq ON documents (bulk_batch_id, bulk_row)
  WHERE bulk_batch_id IS NOT NULL;
CREATE INDEX documents_bulk_batch_idx ON documents (bulk_batch_id)
  WHERE bulk_batch_id IS NOT NULL;
