-- Lead sales-status stages.
--
-- A lead is now worked through a small sales pipeline — New → Contacted →
-- Discovery → Converted / Disqualified — instead of the flat new/qualified/
-- disqualified. Conversion to a deal only happens from Discovery. The old
-- `qualified` (which meant "became a deal") maps to `converted`.
--
-- Enums are recreated (house rule: no ALTER TYPE ADD VALUE) via rename + swap,
-- remapping existing data. No rows are lost.

ALTER TYPE lead_status RENAME TO lead_status_old;

CREATE TYPE lead_status AS ENUM ('new', 'contacted', 'discovery', 'converted', 'disqualified');

ALTER TABLE leads ALTER COLUMN status DROP DEFAULT;
ALTER TABLE leads
  ALTER COLUMN status TYPE lead_status
  USING (CASE status::text WHEN 'qualified' THEN 'converted' ELSE status::text END::lead_status);
ALTER TABLE leads ALTER COLUMN status SET DEFAULT 'new';

DROP TYPE lead_status_old;
