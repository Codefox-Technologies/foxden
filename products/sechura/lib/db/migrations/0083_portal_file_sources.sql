-- A published file or its history can contain a copied id. Retire that generation
-- immediately. The normal worker rebuilds in batches from the original records.
-- Reproject AI people too, whose old values were ids without display names.
WITH bumped AS (
  UPDATE portal_generation g
     SET live = NULL, target = target + 1, bumped_at = now(), published_at = NULL
   WHERE EXISTS (
     SELECT 1 FROM portal_field f WHERE f.board_id = g.board_id
       AND (f.type = 'file' OR (f.type = 'ai' AND f.display->>'resultType' = 'person'))
   )
   RETURNING board_id, workspace_id, target
)
INSERT INTO job_outbox (id, kind, payload)
SELECT gen_random_uuid()::text, 'portal.rebuild',
       jsonb_build_object('workspaceId', workspace_id, 'boardId', board_id, 'target', target)
  FROM bumped;
