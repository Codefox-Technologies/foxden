-- Custom fields on partners and partnership leads (PART-09; Corwin, 25 Oct: the
-- last day of the configuration plan). An admin adds a field on the partner's
-- or the partnership lead's page, as on the other records, and each record
-- keeps its values in its own custom_fields object (modules/custom-fields).
--
-- No data: the entity check is swapped for a wider one, and both tables get
-- the jsonb column 0116 gave the other four. Every existing row reads {} (no
-- values), so production looks exactly as before. A constant default is a
-- catalogue change, not a table rewrite; the short lock timeout keeps a busy
-- table from queueing writes behind it. A link to a record still points at a
-- lead, contact, company or opportunity only (custom_fields_target_check).
-- To undo on a test database: restore 0116's entity check and ALTER TABLE
-- partners, partner_leads DROP COLUMN custom_fields; production rolls back
-- the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE custom_fields DROP CONSTRAINT custom_fields_entity_check;
ALTER TABLE custom_fields ADD CONSTRAINT custom_fields_entity_check
  CHECK (entity IN ('lead', 'contact', 'company', 'deal', 'partner', 'partner_lead'));

ALTER TABLE partners ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT partners_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
ALTER TABLE partner_leads ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT partner_leads_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
