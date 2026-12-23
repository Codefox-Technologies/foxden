-- Round B's scoring (B3 DESIGN 9, 11.5): Fennec's companies, read through the companies door while linked.

-- The company Fennec says a mirrored contact works at (the contacts door's companyId).
ALTER TABLE contacts ADD COLUMN fennec_company_id text;
CREATE INDEX contacts_fennec_company_idx ON contacts (fennec_company_id) WHERE fennec_company_id IS NOT NULL;

-- A read-only mirror of what groups people into an account: nothing else crosses (no notes, phone, owner or custom fields).
CREATE TABLE fennec_companies (
  id text PRIMARY KEY,
  name text NOT NULL,
  website_host text,
  vertical text,
  company_size text,
  location text,
  -- A test record in Fennec: kept, and left out of every company figure and field.
  is_test boolean NOT NULL DEFAULT false,
  url text NOT NULL,
  fennec_updated_at timestamptz NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  -- Fennec no longer has it (the daily full read did not find it): its people's company fields stop matching; removed after 30 days.
  gone_at timestamptz
);
CREATE INDEX fennec_companies_gone_idx ON fennec_companies (gone_at) WHERE gone_at IS NOT NULL;

-- Where the companies read goes on from, and when it last went round them all.
ALTER TABLE fennec_link ADD COLUMN companies_cursor text;
ALTER TABLE fennec_link ADD COLUMN companies_read_at timestamptz;
