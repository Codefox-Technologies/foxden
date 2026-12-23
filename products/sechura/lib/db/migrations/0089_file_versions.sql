-- Lane PAR-FILES (gap 13): immutable versions for files.
--
-- 1. A new version of a file is a new `file` row, with its own immutable object (`files/<id>`, as
--    0060 holds every file), in the lineage of the file it replaces. `version_of` names the
--    lineage's first file and is NULL on that first file, which every file is today; `version`
--    counts from 1. `restored_from` names the earlier version whose contents a restore copied into
--    this one. No foreign keys: a lineage lives and dies with its record (the record's cascade
--    removes every version together), and a workspace file imports its rows in id order.
--    Existing rows are not rewritten: the columns arrive with a constant default (a catalog change),
--    and every file stays version 1 of its own lineage.
ALTER TABLE file ADD COLUMN version_of uuid;
ALTER TABLE file ADD COLUMN version integer NOT NULL DEFAULT 1;
ALTER TABLE file ADD COLUMN restored_from uuid;
ALTER TABLE file ADD CONSTRAINT file_version_lineage CHECK (version >= 1 AND (version_of IS NULL) = (version = 1));
-- Two versions of one lineage never share a number (the record's row lock already orders uploads).
CREATE UNIQUE INDEX file_version_uq ON file (version_of, version) WHERE version_of IS NOT NULL;
