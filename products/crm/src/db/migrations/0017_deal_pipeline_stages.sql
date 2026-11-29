-- Deal pipeline stages for the split model (Bastian, 2026-07-29). A converted
-- lead becomes a deal at Qualified Opportunity, then Proposal/Commercials, then
-- Closed Won / Closed Lost. Reconfigure the codefox-services pipeline: add the 4
-- target stages, remap every existing deal onto them (nothing lost — deal.stage_id
-- is RESTRICT so we remap before deleting), then drop the old stages.
-- analytics_events.stage_id is ON DELETE SET NULL, so historical events detach
-- cleanly. A fresh DB seeds these stages directly (this is then a no-op).

DO $$
DECLARE
  pid text;
BEGIN
  SELECT id INTO pid FROM pipelines WHERE slug = 'codefox-services';
  IF pid IS NULL THEN RETURN; END IF;

  -- 1. Add the 4 target stages (idempotent by slug).
  IF NOT EXISTS (
    SELECT 1 FROM pipeline_stages WHERE pipeline_id = pid AND slug = 'qualified-opportunity'
  ) THEN
    INSERT INTO pipeline_stages (id, pipeline_id, name, slug, position, is_won, is_lost) VALUES
      ('stg_' || substr(md5(random()::text || clock_timestamp()::text), 1, 22), pid, 'Qualified Opportunity', 'qualified-opportunity', 0, false, false),
      ('stg_' || substr(md5(random()::text || clock_timestamp()::text), 1, 22), pid, 'Proposal/Commercials', 'proposal-commercials', 1, false, false),
      ('stg_' || substr(md5(random()::text || clock_timestamp()::text), 1, 22), pid, 'Closed Won', 'closed-won', 2, true, false),
      ('stg_' || substr(md5(random()::text || clock_timestamp()::text), 1, 22), pid, 'Closed Lost', 'closed-lost', 3, false, true);
  END IF;

  -- 2. Remap existing deals off the old stages onto the new ones.
  UPDATE deals d
  SET stage_id = (
    SELECT ns.id FROM pipeline_stages ns
    WHERE ns.pipeline_id = pid
      AND ns.slug = CASE
        WHEN os.is_won THEN 'closed-won'
        WHEN os.is_lost THEN 'closed-lost'
        WHEN os.slug = 'proposal-sent' THEN 'proposal-commercials'
        ELSE 'qualified-opportunity'
      END
  )
  FROM pipeline_stages os
  WHERE d.stage_id = os.id
    AND os.pipeline_id = pid
    AND os.slug NOT IN ('qualified-opportunity', 'proposal-commercials', 'closed-won', 'closed-lost');

  -- 3. Drop the now-unreferenced old stages.
  DELETE FROM pipeline_stages
  WHERE pipeline_id = pid
    AND slug NOT IN ('qualified-opportunity', 'proposal-commercials', 'closed-won', 'closed-lost');
END $$;
