-- Partner attribution across the CRM (Partners referral scheme, Phase 1 — Bastian).
--
-- Four nullable foreign keys, each answering "which partner introduced this?":
-- one per lead, contact, company and deal. ON DELETE RESTRICT is deliberate —
-- attribution is a commercial record and must not be erased by deleting a
-- partner; a partner who stops working with us is set to `ended`, not deleted
-- (see the payout ledger's RESTRICT too). The deal's is the only one that later
-- carries a percentage.
--
-- The columns are plain `text` in the drizzle model (no back-reference), because
-- `partners` already references contacts/companies and a model-level FK the
-- other way would be an import cycle — this mirrors
-- `partner_leads.converted_partner_id`. The real FK + RESTRICT live here in SQL.
--
-- `deals.partner_attribution_conflict` is set when lead-conversion inheritance
-- finds disagreeing partner sources (lead vs contact vs company): the lead's
-- partner wins, an audit event names all sources, and this flags the deal until
-- a human confirms.
--
-- Additive and all-nullable, no backfill (matches 0037–0040).

ALTER TABLE contacts  ADD COLUMN partner_id text REFERENCES partners(id) ON DELETE RESTRICT;
ALTER TABLE companies ADD COLUMN partner_id text REFERENCES partners(id) ON DELETE RESTRICT;
ALTER TABLE leads     ADD COLUMN partner_id text REFERENCES partners(id) ON DELETE RESTRICT;
ALTER TABLE deals     ADD COLUMN partner_id text REFERENCES partners(id) ON DELETE RESTRICT;

CREATE INDEX contacts_partner_idx  ON contacts(partner_id);
CREATE INDEX companies_partner_idx ON companies(partner_id);
CREATE INDEX leads_partner_idx     ON leads(partner_id);
CREATE INDEX deals_partner_idx     ON deals(partner_id);

ALTER TABLE deals ADD COLUMN partner_attribution_conflict boolean NOT NULL DEFAULT false;
