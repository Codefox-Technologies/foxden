-- The milestone log (Bastian's PRD of 5 October, section 5, Part C): one row per
-- proof that a company reached a step of the sales cycle, so a number never
-- goes down when a company moves on, drops out or is lost.
--
-- Rows are never deleted. A mistake is voided (voided_at, with who and why),
-- and deleting a lead or an opportunity only empties its link: both are
-- ON DELETE SET NULL, never cascade. step and proof are text, not enums, so a
-- step can be added later without a migration.
--
-- A new, empty table and an index on leads: safe on a live database. Nothing is backfilled here;
-- the history is built by a separate script, run only once Bastian approves it.
CREATE TABLE pipeline_milestones (
  id text PRIMARY KEY,
  -- The company id; for a lead with no company, its contact's company; failing
  -- that, the lead's own id until a company is linked.
  company_key text NOT NULL,
  -- Starts at 1. A company that was nurtured, dropped or lost and books a new
  -- discovery starts the next one (rule 8).
  cycle integer NOT NULL DEFAULT 1,
  lead_id text REFERENCES leads(id) ON DELETE SET NULL,
  deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  step text NOT NULL,
  -- When it really happened (the meeting, the call, the signing), never the click.
  happened_at timestamptz NOT NULL,
  -- call, meeting, email, nda_paper, stage_move, manual or filled_in.
  proof text NOT NULL,
  -- The id of the call, meeting, paper or stage move's audit row.
  proof_ref text,
  -- For a filled-in row, the row that caused it.
  caused_by_id text REFERENCES pipeline_milestones(id) ON DELETE SET NULL,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  voided_at timestamptz,
  voided_by text REFERENCES users(id) ON DELETE SET NULL,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX pipeline_milestones_company_step_idx ON pipeline_milestones (company_key, step, cycle);
CREATE INDEX pipeline_milestones_lead_idx ON pipeline_milestones (lead_id);
CREATE INDEX pipeline_milestones_deal_idx ON pipeline_milestones (deal_id);
CREATE INDEX pipeline_milestones_proof_ref_idx ON pipeline_milestones (proof_ref);
CREATE INDEX pipeline_milestones_caused_by_idx ON pipeline_milestones (caused_by_id);
-- One row per proof: two deliveries of the same webhook processed at once
-- cannot both write it. A recording with people from two companies proves a
-- step for each lead, hence the lead in the key; NDA paper names no lead, so
-- its opportunity stands in. A row whose link was emptied (its lead or its
-- opportunity deleted) falls back to its own id, so deleting the second lead
-- one recording proved never collides with the first.
CREATE UNIQUE INDEX pipeline_milestones_proof_once_idx
  ON pipeline_milestones (step, proof, proof_ref, COALESCE(lead_id, CASE WHEN proof = 'nda_paper' THEN deal_id END, id))
  WHERE proof_ref IS NOT NULL;

-- Which leads an opportunity was converted from: read when a company is set on
-- the opportunity, and when a company-less opportunity's rows are keyed.
CREATE INDEX leads_qualified_deal_idx ON leads (qualified_deal_id);
