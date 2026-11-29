-- Standard weighted-pipeline stage probabilities (brief §5). Fixed, transparent
-- weights that give the non-AI forecast baseline: Weighted Deal Value = deal
-- value x stage probability. Stored separately from any future AI probability,
-- which never overwrites this (brief "Preserve standard and AI calculations").
--
-- Nullable: a stage with no set probability contributes 0 to the weighted
-- forecast (its deals still count toward Total Open Pipeline). "Discovery" (10%
-- in the brief) is a lead status here, not a deal stage, so it lives in the lead
-- funnel and has no row in pipeline_stages — see docs/crm CLAUDE.md.
ALTER TABLE pipeline_stages ADD COLUMN IF NOT EXISTS probability integer;

-- Seed the codefox-services deal stages. Keyed by slug; a no-match is a no-op,
-- so this is safe across pipelines that don't use these slugs.
UPDATE pipeline_stages SET probability = 30  WHERE slug = 'qualified-opportunity' AND probability IS NULL;
UPDATE pipeline_stages SET probability = 60  WHERE slug = 'proposal-commercials'  AND probability IS NULL;
UPDATE pipeline_stages SET probability = 80  WHERE slug = 'negotiation-decision'  AND probability IS NULL;
UPDATE pipeline_stages SET probability = 100 WHERE slug = 'closed-won'            AND probability IS NULL;
UPDATE pipeline_stages SET probability = 0   WHERE slug = 'closed-lost'           AND probability IS NULL;
