-- Partners — the converted form of a Potential Partnership Lead (Bastian).
--
-- A partner lead is "converted into some sort of a deal ... found in Partners":
-- this is that record. It captures the partnership terms Bastian asked for — the
-- nature of the partnership, whether a signed agreement is in place, and the
-- commission percentage — alongside the contact + company (reused from the CRM).
-- Deliberately its own table, not a row in `deals`: a partnership is not a sales
-- opportunity (no pipeline/stage/forecast value), so keeping it separate keeps
-- the sales pipeline clean. Additive only, no backfill.

CREATE TYPE partner_status AS ENUM ('pending', 'active', 'ended');

CREATE TABLE partners (
  id text PRIMARY KEY,
  partner_lead_id text REFERENCES partner_leads(id) ON DELETE SET NULL,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  name text NOT NULL,
  -- The nature of the partnership (Bastian), carried over from the lead on convert.
  partnership_nature text,
  -- Commission percentage, 0.00–100.00 (numeric, not float, to avoid rounding drift).
  commission_pct numeric(5, 2),
  -- The signed agreement between the parties: whether one is in place, when it was
  -- signed, and a link/reference to where it lives (a document upload can follow).
  agreement_signed boolean NOT NULL DEFAULT false,
  agreement_signed_at date,
  agreement_url text,
  agreement_notes text,
  location text,
  status partner_status NOT NULL DEFAULT 'pending',
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX partners_contact_idx ON partners(contact_id);
CREATE INDEX partners_company_idx ON partners(company_id);
CREATE INDEX partners_owner_idx ON partners(owner_id);
CREATE INDEX partners_status_idx ON partners(status);
CREATE INDEX partners_brand_idx ON partners(brand_id);

-- Link a converted partner lead back to the Partner it became (mirrors
-- leads.qualified_deal_id). Nullable — set only on convert.
ALTER TABLE partner_leads
  ADD COLUMN converted_partner_id text REFERENCES partners(id) ON DELETE SET NULL;
