-- 0041_suite_files_library: the gateway's file bytes move to Library.
--
-- Library is the suite's one file store (docs/2026-11-09-library-file-store.md).
-- From this migration on, `modules/suite-files/service.ts` writes a file's bytes
-- through `productObjectStore("management")` (Library when the box links Admin
-- to it, Admin's own `STORAGE_DIR` volume standalone) under the key
-- `suite-files/<id>`, and the row keeps only that key.
--
--  - `object_key`: where a ready file's bytes are. A row written before this
--    migration keeps its bytes in `bytes` (bytea) and no key, and is still read
--    from there until it expires (seven days) or
--    `scripts/move-files-to-library.mjs` moves it. A ready row has exactly one
--    of the two.
--  - `deleted`: a tombstone. A delete or the purge marks a file with an object
--    `deleted` in the transaction that audits it, and only then deletes the
--    object and the row, outside it; a tombstone is never read, listed or
--    counted against the quota, and the hourly purge retries one whose object
--    could not be deleted. A bytea row is still deleted outright.
--  - A `pending` row with a key is a write in flight: the row (and its size,
--    against the quota) is committed before the object is written, so no
--    object ever exists that no row names, and the purge deletes both if the
--    write never finishes.
--
-- Additive: one nullable column, and the status and ready checks widened.
-- Every existing row satisfies the new checks unchanged. Never edit an applied
-- migration; add a new file instead.

ALTER TABLE suite_files ADD COLUMN object_key text;

ALTER TABLE suite_files DROP CONSTRAINT suite_files_status_ck;
ALTER TABLE suite_files ADD CONSTRAINT suite_files_status_ck CHECK (status IN ('pending', 'ready', 'deleted'));

-- A ready file has its digest, and its bytes in exactly one place: the row
-- (old files, at their true size) or the object store.
ALTER TABLE suite_files DROP CONSTRAINT suite_files_ready_ck;
ALTER TABLE suite_files ADD CONSTRAINT suite_files_ready_ck CHECK (
  status <> 'ready' OR (
    sha256 IS NOT NULL AND (
      (bytes IS NOT NULL AND object_key IS NULL AND octet_length(bytes) = size_bytes)
      OR (bytes IS NULL AND object_key IS NOT NULL)
    )
  )
);

-- The key is the id's, so a row can never point at another file's object.
ALTER TABLE suite_files ADD CONSTRAINT suite_files_object_key_ck CHECK (object_key IS NULL OR object_key = 'suite-files/' || id);

-- A tombstone exists only to have its object deleted.
ALTER TABLE suite_files ADD CONSTRAINT suite_files_deleted_ck CHECK (status <> 'deleted' OR (bytes IS NULL AND object_key IS NOT NULL));

-- The purge's retry of tombstones.
CREATE INDEX suite_files_deleted_idx ON suite_files (id) WHERE status = 'deleted';
