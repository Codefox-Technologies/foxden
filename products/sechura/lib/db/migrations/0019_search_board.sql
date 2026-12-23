-- Sechura — 0019 (merge-2, Q-review #3): search_doc carries the record's
-- board, so the full-text scan is pre-filtered to boards the reader holds
-- (plus the types a participant grant can reach) BEFORE ranking. Without it
-- every query scanned every matching slot in the workspace, and its time
-- grew with matches in records the searcher can't read.
--
-- The column is the record's board_id, kept by the core (lib/core/search/
-- sync.ts: every write, and a board move). Depends only on 0011.

ALTER TABLE search_doc ADD COLUMN board_id uuid;

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT ot.id, ot.table_name FROM object_type ot
           WHERE EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = ot.table_name) LOOP
    EXECUTE format('UPDATE search_doc s SET board_id = r.board_id FROM %I r WHERE r.id = s.record_id AND s.object_type_id = %L::uuid',
                   t.table_name, t.id);
  END LOOP;
END $$;

-- A slot whose record row is gone can't be matched anyway.
DELETE FROM search_doc WHERE board_id IS NULL;
ALTER TABLE search_doc ALTER COLUMN board_id SET NOT NULL;

-- board_id = ANY(...) AND tsv @@ q in one GIN scan.
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE INDEX search_doc_board_tsv_idx ON search_doc USING gin (board_id, tsv);
