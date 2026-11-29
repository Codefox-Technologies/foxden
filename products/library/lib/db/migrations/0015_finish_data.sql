-- Library, 0015: phase 1's loose ends in the data (docs/2026-10-30-library-design.md §5.7, §7.3,
-- §15.4, §22, Appendix A.3).
--
-- 1. `links.target_path`: a markdown link written in a mirrored file to another file by its path
--    (`[runbook](../ops/runbook.md#restore)`), as written and decoded, without its anchor. A mirror's
--    run resolves it against `mirror_files` once it knows where every file is (lib/links/paths.ts), so
--    it is a link and a backlink like `[[Page]]`. NULL for every other link.
-- 2. Imported versions name their author, never the importer. `imported_author` is the git author's
--    name when nobody in the organisation has their address: shown, marked as imported, and never an
--    account. `imported_by` is whoever ran the import (or set up the mirror) for every version an
--    importer writes, so the importer stays on the record. A version with an imported author may
--    have no author here, so `author_ids` may be empty for it alone. Both are immutable, like the
--    rest of a version.
-- 3. `spaces.upload_quota_mb`: a space's own upload quota, set by an admin (§15.4, §19). NULL is the
--    operator's default (`LIBRARY_SPACE_QUOTA_MB`); 0 is no quota.
-- 4. The job queue's housekeeping: a kind-first index, so a worker leasing its own kinds never walks
--    the write path's events (which no worker leases in phase 1), and the extractor's hourly sweep
--    prunes those events and finished jobs past `LIBRARY_OUTBOX_RETENTION_DAYS`.
-- 5. `mirror_deliveries` is pruned past `LIBRARY_MIRROR_DELIVERY_RETENTION_DAYS`, by when it came.

ALTER TABLE links ADD COLUMN target_path text;

ALTER TABLE versions ADD COLUMN imported_author text CHECK (imported_author IS NULL OR length(imported_author) BETWEEN 1 AND 200);
ALTER TABLE versions ADD COLUMN imported_by text;
ALTER TABLE versions
  ADD CONSTRAINT versions_imported_by_fk FOREIGN KEY (organisation_id, imported_by) REFERENCES users (organisation_id, id),
  ADD CONSTRAINT versions_imported_author_is_imported CHECK (imported_author IS NULL OR channel = 'import');
ALTER TABLE versions DROP CONSTRAINT versions_author_ids_check;
ALTER TABLE versions ADD CONSTRAINT versions_author_ids_check CHECK (cardinality(author_ids) >= 1 OR imported_author IS NOT NULL);

CREATE OR REPLACE FUNCTION versions_immutable() RETURNS trigger AS $$
DECLARE
  purging boolean := current_setting('library.purge', true) IS NOT DISTINCT FROM 'on';
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF purging THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'versions are never deleted outside a purge (version %)', OLD.id;
  END IF;
  IF ROW(NEW.id, NEW.organisation_id, NEW.page_id, NEW.number, NEW.author_ids, NEW.channel,
         NEW.mcp_session_id, NEW.note, NEW.created_at, NEW.imported_author, NEW.imported_by)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.organisation_id, OLD.page_id, OLD.number, OLD.author_ids, OLD.channel,
         OLD.mcp_session_id, OLD.note, OLD.created_at, OLD.imported_author, OLD.imported_by) THEN
    RAISE EXCEPTION 'versions are immutable: only the name and the credential flag change (version %)', OLD.id;
  END IF;
  IF NOT purging AND ROW(NEW.markdown, NEW.blob_hash, NEW.file_name, NEW.purged_at)
                     IS DISTINCT FROM ROW(OLD.markdown, OLD.blob_hash, OLD.file_name, OLD.purged_at) THEN
    RAISE EXCEPTION 'a version''s content changes only in a purge (version %)', OLD.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

ALTER TABLE spaces ADD COLUMN upload_quota_mb integer CHECK (upload_quota_mb IS NULL OR upload_quota_mb >= 0);

CREATE INDEX job_outbox_kind_poll_idx ON job_outbox (kind, status, run_at);

CREATE INDEX mirror_deliveries_received_idx ON mirror_deliveries (received_at);
