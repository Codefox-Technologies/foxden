-- Bastian's Company records (#6): promote companies from a bare name/website row
-- to a first-class record. Adds the CRM profile fields (LinkedIn, Vertical,
-- Company Size) plus three nullable FKs — Account Owner (users) and a designated
-- Primary Contact + Decision-Maker (contacts, may be the same person). Company
-- Size is text-backed like leads/contacts, validated in the app via COMPANY_SIZES.
-- All nullable, no backfill.
ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS linkedin_url text,
  ADD COLUMN IF NOT EXISTS vertical text,
  ADD COLUMN IF NOT EXISTS company_size text,
  ADD COLUMN IF NOT EXISTS account_owner_id text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS primary_contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS decision_maker_id text REFERENCES contacts(id) ON DELETE SET NULL;
