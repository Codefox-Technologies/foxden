-- Stage roles (Anselm, 21 Oct: "stage roles, so rules stop depending on
-- Codefox's stage names"). Every rule that named a stage by its slug now asks
-- the stage's role: the negotiation milestone, the partner portal's ladder and
-- the lead progress a converted lead reaches. An admin gives a stage its role
-- on the board's stage menu, in Settings → Pipelines and over update_stage.
-- Won and lost stay the is_won / is_lost flags; role is for the open stages.
--
-- The roles are written here for the stages these rules named, by the slugs
-- the rules used, so every number and every partner's ladder reads as before.
-- shows_own_name keeps what the portal showed a partner: a stage still
-- carrying its seeded name read the portal's own word for its rung, any other
-- name the instance's. Renaming a stage turns it on.
--
-- Two nullable or defaulted columns are catalogue-only changes on Postgres 11+
-- (no rewrite); the updates touch one pipeline's handful of rows. To undo on
-- a test database: ALTER TABLE pipeline_stages DROP COLUMN role, DROP COLUMN
-- shows_own_name; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE pipeline_stages
  ADD COLUMN role text CHECK (role IN ('qualified', 'scoping', 'trial', 'proposal', 'negotiation')),
  ADD COLUMN shows_own_name boolean NOT NULL DEFAULT true;

UPDATE pipeline_stages SET role = CASE slug
    WHEN 'qualified-opportunity' THEN 'qualified'
    WHEN 'scoping-audit' THEN 'scoping'
    WHEN 'poc' THEN 'trial'
    WHEN 'proposal-commercials' THEN 'proposal'
    WHEN 'negotiation-decision' THEN 'negotiation'
  END
WHERE slug IN ('qualified-opportunity', 'scoping-audit', 'poc', 'proposal-commercials', 'negotiation-decision')
  AND NOT is_won AND NOT is_lost;

UPDATE pipeline_stages SET shows_own_name = false
WHERE (slug, name) IN (
  ('qualified-opportunity', 'Qualified'),
  ('proposal-commercials', 'Proposal & Commercials'),
  ('negotiation-decision', 'Negotiation / Decision'),
  ('closed-won', 'Closed Won'),
  ('closed-lost', 'Closed Lost')
);
