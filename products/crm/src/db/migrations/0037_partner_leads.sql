-- Potential Partnership Leads (PPL) bucket — Bastian's request.
--
-- The partnership twin of the inbound `leads` bucket: organisations that could
-- partner with us and bring business, kept OUT of the sales-lead funnel so they
-- never pollute pipeline/forecast metrics. A rep works one through new →
-- contacted, then Converts it into a Partner (0038, next PR) or Disqualifies it.
-- Reuses contacts/companies for the contact + company details. Additive only —
-- no existing table touched, no backfill.

CREATE TYPE partner_lead_status AS ENUM ('new', 'contacted', 'converted', 'disqualified');

CREATE TABLE partner_leads (
  id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  source contact_source NOT NULL DEFAULT 'manual',
  source_detail text,
  -- Free-text description of the nature of the potential partnership (Bastian).
  partnership_nature text,
  -- Region the partner is based in (free text), consistent with every other entity.
  location text,
  message text,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  status partner_lead_status NOT NULL DEFAULT 'new',
  disqualified_reason text,
  converted_at timestamptz,
  disqualified_at timestamptz,
  decision_actor_id text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX partner_leads_status_idx ON partner_leads(status);
CREATE INDEX partner_leads_owner_idx ON partner_leads(owner_id);
CREATE INDEX partner_leads_contact_idx ON partner_leads(contact_id);
CREATE INDEX partner_leads_brand_status_idx ON partner_leads(brand_id, status);
