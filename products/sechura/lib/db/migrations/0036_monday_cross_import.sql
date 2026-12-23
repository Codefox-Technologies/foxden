-- Sechura Work, 0036: links across monday imports (lane MS).
--
-- An import of one monday workspace can now link to boards an EARLIER import
-- made in the same Sechura workspace (a connect-boards column to them becomes a
-- real link, a mirror through it a lookup), and `--relink` turns an earlier
-- run's text fallbacks into links. Three new kinds of map row make that exact:
--
--   board        monday board id            → the object type it became
--   field        '<board id>/<column id>'   → the field that column is now
--   column_links '<item id>/<field key>'    → the record whose link field was
--                                             filled (commits with the write, so
--                                             a re-run or a resume never fills a
--                                             field twice)
--
-- Imports finished before this migration recorded none of the first two. They
-- are backfilled from each import's stored mapping report (its boards' type
-- keys and its columns' field keys), resolved against the live configuration:
-- only types and fields that still exist. The newest report wins. Nothing else
-- changes, and no record, field or view is touched here.

ALTER TABLE monday_import_map DROP CONSTRAINT monday_import_map_kind_check;
ALTER TABLE monday_import_map ADD CONSTRAINT monday_import_map_kind_check
  CHECK (kind IN ('user','item','update','reply','links','board','field','column_links'));

WITH boards AS (
  SELECT i.id AS import_id, i.workspace_id, i.created_at, b->>'mondayBoardId' AS board_id, b->>'typeKey' AS type_key, b->'columns' AS columns
  FROM monday_import i CROSS JOIN LATERAL jsonb_array_elements(i.report->'boards') b
  WHERE jsonb_typeof(i.report->'boards') = 'array'
  UNION ALL
  SELECT i.id, i.workspace_id, i.created_at, b->'sub'->>'mondayBoardId', b->'sub'->>'typeKey', b->'sub'->'columns'
  FROM monday_import i CROSS JOIN LATERAL jsonb_array_elements(i.report->'boards') b
  WHERE jsonb_typeof(i.report->'boards') = 'array' AND jsonb_typeof(b->'sub') = 'object'
), typed AS (
  SELECT DISTINCT ON (bs.workspace_id, bs.board_id) bs.*, t.id AS type_id
  FROM boards bs JOIN object_type t ON t.workspace_id = bs.workspace_id AND t.key = bs.type_key
  WHERE bs.board_id IS NOT NULL
  ORDER BY bs.workspace_id, bs.board_id, bs.created_at DESC
), board_rows AS (
  INSERT INTO monday_import_map (workspace_id, kind, monday_id, target_id, import_id)
  SELECT workspace_id, 'board', board_id, type_id, import_id FROM typed
  ON CONFLICT DO NOTHING
  RETURNING 1
), cols AS (
  -- One row per column with exactly one field (a column's report line names its field key).
  SELECT ty.workspace_id, ty.import_id, ty.type_id, ty.board_id, c->>'columnId' AS column_id, min(c->>'fieldKey') AS field_key
  FROM typed ty CROSS JOIN LATERAL jsonb_array_elements(ty.columns) c
  WHERE jsonb_typeof(ty.columns) = 'array' AND c->>'fieldKey' IS NOT NULL AND c->>'columnId' IS NOT NULL
  GROUP BY ty.workspace_id, ty.import_id, ty.type_id, ty.board_id, c->>'columnId'
  HAVING count(*) = 1
)
INSERT INTO monday_import_map (workspace_id, kind, monday_id, target_id, import_id)
SELECT cols.workspace_id, 'field', cols.board_id || '/' || cols.column_id, f.id, cols.import_id
FROM cols JOIN field f ON f.object_type_id = cols.type_id AND f.key = cols.field_key AND f.dropped_at IS NULL AND f.archived_at IS NULL
WHERE length(cols.board_id || '/' || cols.column_id) <= 200
ON CONFLICT DO NOTHING;
