-- An accepted prospect becomes a lead or an opportunity, as its campaign says
-- (PART-16; Corwin, 25 Oct: the last day of the configuration plan). Until now
-- every accepted prospect became an opportunity once a person was named,
-- skipping the lead funnel. A campaign now carries accept_as: 'lead' (the
-- default for a new campaign: people start as leads) or 'deal'.
--
-- Every campaign that exists keeps what it does: the column is added with the
-- default 'deal', which fills the existing rows, and the default then becomes
-- 'lead' for the campaigns made from now on. Both are catalogue changes on a
-- table of a handful of rows. converted_lead_id is the lead a prospect became,
-- beside converted_deal_id; nullable, no default.
--
-- To undo on a test database: ALTER TABLE acquisition_campaigns DROP COLUMN
-- accept_as; ALTER TABLE acquisition_campaign_prospects DROP COLUMN
-- converted_lead_id. Production rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE acquisition_campaigns ADD COLUMN accept_as text NOT NULL DEFAULT 'deal'
  CONSTRAINT acquisition_campaigns_accept_as_ck CHECK (accept_as IN ('lead', 'deal'));
ALTER TABLE acquisition_campaigns ALTER COLUMN accept_as SET DEFAULT 'lead';

ALTER TABLE acquisition_campaign_prospects ADD COLUMN converted_lead_id text
  REFERENCES leads(id) ON DELETE SET NULL;
