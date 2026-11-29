-- Pulse Discovery handoff: mark the qualification stage independently of its
-- mutable name/slug and retain opportunity-level Pulse identity and scheduling.

ALTER TABLE pipeline_stages
  ADD COLUMN pulse_handoff_trigger boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX pipeline_stages_one_pulse_handoff_trigger_uq
  ON pipeline_stages (pipeline_id)
  WHERE pulse_handoff_trigger;

-- The canonical Codefox pipeline starts Discovery at Qualified Opportunity.
UPDATE pipeline_stages ps
SET pulse_handoff_trigger = true,
    name = 'Qualified'
FROM pipelines p
WHERE ps.pipeline_id = p.id
  AND p.slug = 'codefox-services'
  AND ps.slug = 'qualified-opportunity';

ALTER TABLE deals
  ADD COLUMN agreed_start_at timestamptz,
  ADD COLUMN pulse_fennec_company_id text,
  ADD COLUMN pulse_company_id text,
  ADD COLUMN pulse_workstream_id text,
  ADD COLUMN pulse_qualified_at timestamptz,
  ADD COLUMN pulse_signed_at timestamptz;

-- Preserve the company identity returned by the legacy handoff where present.
UPDATE deals SET pulse_company_id = pulse_org_id WHERE pulse_org_id IS NOT NULL;

ALTER TABLE deals
  ADD CONSTRAINT deals_pulse_result_pair_ck CHECK (
    (pulse_company_id IS NULL) = (pulse_workstream_id IS NULL)
    OR pulse_org_id IS NOT NULL
  ),
  ADD CONSTRAINT deals_pulse_fennec_company_stable_ck CHECK (
    pulse_fennec_company_id IS NULL OR pulse_fennec_company_id = company_id
  ),
  ADD CONSTRAINT deals_pulse_result_has_fennec_company_ck CHECK (
    pulse_workstream_id IS NULL OR pulse_fennec_company_id IS NOT NULL
  );
