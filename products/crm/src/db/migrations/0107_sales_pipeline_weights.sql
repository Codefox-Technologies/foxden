-- Bastian's sales model, 7 October 2026. Keep existing stage ids and history.
-- Only the Codefox pipeline is affected. Custom weights remain configured.
DO $$
DECLARE
  pipeline_row record;
  stage_row record;
  insert_at integer;
BEGIN
  FOR pipeline_row IN SELECT id FROM pipelines WHERE slug = 'codefox-services' LOOP
    FOR stage_row IN SELECT * FROM (VALUES
      ('scoping-audit', 'Scoping / Audit', 'qualified-opportunity', 10),
      ('poc', 'POC', 'scoping-audit', 15)
    ) AS stages(slug, name, predecessor, probability) LOOP
      IF NOT EXISTS (SELECT 1 FROM pipeline_stages WHERE pipeline_id = pipeline_row.id AND slug = stage_row.slug) THEN
        SELECT position + 1 INTO insert_at FROM pipeline_stages
          WHERE pipeline_id = pipeline_row.id AND slug = stage_row.predecessor;
        IF insert_at IS NOT NULL THEN
          UPDATE pipeline_stages SET position = position + 1
            WHERE pipeline_id = pipeline_row.id AND position >= insert_at;
          INSERT INTO pipeline_stages (id, pipeline_id, slug, name, position, probability)
            VALUES ('stg_' || md5(pipeline_row.id || ':' || stage_row.slug), pipeline_row.id,
              stage_row.slug, stage_row.name, insert_at, stage_row.probability);
        END IF;
      END IF;
    END LOOP;
  END LOOP;
END $$;

UPDATE pipeline_stages s SET probability = weights.new_weight
FROM pipelines p, (VALUES
  ('qualified-opportunity', 30, 5),
  ('scoping-audit', 45, 10),
  ('proposal-commercials', 60, 20),
  ('negotiation-decision', 80, 30)
) AS weights(slug, old_weight, new_weight)
WHERE s.pipeline_id = p.id AND p.slug = 'codefox-services' AND s.slug = weights.slug
  AND (s.probability IS NULL OR s.probability = weights.old_weight);
