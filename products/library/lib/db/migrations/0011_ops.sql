-- Library, 0011: what the monitor reads every minute (docs/2026-10-30-library-design.md §15.5,
-- lib/ops/metrics.ts), kept off the big tables. Two partial indexes, each over the few rows it counts:
-- the versions flagged for a credential (§16.4; a file version is flagged until its scan clears it),
-- and the files that could not be scanned (§5.4). Neither adds a column, so the drizzle mirror is unchanged.
CREATE INDEX versions_flagged_idx ON versions (created_at) WHERE credential_flagged;
CREATE INDEX file_texts_not_scanned_idx ON file_texts (extracted_at) WHERE status = 'not-scanned';

-- A backup that restores (§15.3). pg_restore runs with an empty search_path (pg_dump's own setting) and
-- computes page_search's generated `document` as it copies each row back, so library_search_document's
-- unqualified call to library_title_document found nothing there and every restore of a database with a
-- page in it stopped (found by deploy/restore-verify.sh's drill). The function now carries its own.
ALTER FUNCTION library_search_document(text, text[], text[], text, text) SET search_path = public;
