-- Bastian's confirmed Opportunity workflow (2026-07-30): the pipeline gains a
-- "Negotiation / Decision" stage between Proposal & Commercials and the closed
-- stages, and "Proposal/Commercials" is renamed to "Proposal & Commercials".
-- Existing deals keep their stage (the 4 stages map 1:1); the new stage starts
-- empty. A fresh DB seeds all 5 (seed.ts updated), so this is then a no-op.
DO $$
DECLARE pid text;
BEGIN
  SELECT id INTO pid FROM pipelines WHERE slug = 'codefox-services';
  IF pid IS NULL THEN RETURN; END IF;

  UPDATE pipeline_stages SET name = 'Proposal & Commercials'
   WHERE pipeline_id = pid AND slug = 'proposal-commercials';

  IF NOT EXISTS (SELECT 1 FROM pipeline_stages WHERE pipeline_id = pid AND slug = 'negotiation-decision') THEN
    -- make room at position 2, then insert (shift closed-won/closed-lost down).
    UPDATE pipeline_stages SET position = position + 1 WHERE pipeline_id = pid AND position >= 2;
    INSERT INTO pipeline_stages (id, pipeline_id, name, slug, position, is_won, is_lost)
    VALUES ('stg_' || substr(md5(random()::text || clock_timestamp()::text), 1, 22),
            pid, 'Negotiation / Decision', 'negotiation-decision', 2, false, false);
  END IF;
END $$;
