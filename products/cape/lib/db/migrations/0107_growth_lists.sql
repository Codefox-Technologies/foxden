-- Cape, 0107: a call list Growth feeds (Growth's outreach, its B5).
--
-- An outreach sequence's call step puts a person on a list Cape keeps for that step: made by Growth's signed door the
-- first time (purpose sales), its rows added and taken off one at a time by Growth's reference for the person's
-- enrolment (`leads.reference`), never through the file upload. The numbers are read from Fennec by the person's Fennec
-- contact id, as Cape reads Fennec's answer on a number today. Before each dial from such a list Cape asks Growth
-- whether the enrolment is still active (`lib/integrations/growth/`), and admission's rule 5 refuses the dial when the
-- answer is not from the last minute (`growth_unchecked`) or says it is not (`growth_stopped`).
--
--  - lists.source: 'upload' (every list before this) or 'growth'; growth_key, the sequence and step it was made for,
--    one list each (a partial unique index).
--  - leads.fennec_contact_id: the Fennec contact a Growth row is for; growth_active and growth_answered_at: Growth's
--    last answer before a dial.
ALTER TABLE lists ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'upload';
ALTER TABLE lists ADD CONSTRAINT lists_source_check CHECK (source IN ('upload', 'growth'));
ALTER TABLE lists ADD COLUMN IF NOT EXISTS growth_key text;
ALTER TABLE lists ADD CONSTRAINT lists_growth_key_check CHECK ((source = 'growth') = (growth_key IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS lists_growth_key_uq ON lists (tenant_id, growth_key) WHERE source = 'growth';

ALTER TABLE leads ADD COLUMN IF NOT EXISTS fennec_contact_id text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS growth_active boolean;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS growth_answered_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS leads_growth_ref_uq ON leads (list_id, reference) WHERE reference IS NOT NULL AND fennec_contact_id IS NOT NULL;

-- A Growth row taken off because the person stopped (or moved on) in outreach closes as 'outreach'.
ALTER TABLE leads DROP CONSTRAINT leads_close_reason;
ALTER TABLE leads ADD CONSTRAINT leads_close_reason CHECK (close_reason IS NULL OR close_reason IN
  ('called', 'expired', 'archived', 'terminal', 'opted-out', 'callback', 'exhausted', 'no-rule', 'no-numbers', 'outreach'));
