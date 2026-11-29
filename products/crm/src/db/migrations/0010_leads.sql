-- Inbound leads bucket.
--
-- Inbound submissions used to become a deal immediately. They now land here as a
-- lead (status 'new'); a human Qualifies a lead into a deal or Disqualifies it.
-- Additive only — deals/pipelines/contacts are untouched, no data backfill.

CREATE TYPE lead_status AS ENUM ('new', 'qualified', 'disqualified');

CREATE TABLE leads (
  id text PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  source contact_source NOT NULL DEFAULT 'website',
  source_detail text,
  message text,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  status lead_status NOT NULL DEFAULT 'new',
  qualified_deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  disqualified_reason text,
  qualified_at timestamptz,
  disqualified_at timestamptz,
  decision_actor_id text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX leads_status_idx ON leads(status);
CREATE INDEX leads_owner_idx ON leads(owner_id);
CREATE INDEX leads_contact_idx ON leads(contact_id);
CREATE INDEX leads_brand_status_idx ON leads(brand_id, status);
