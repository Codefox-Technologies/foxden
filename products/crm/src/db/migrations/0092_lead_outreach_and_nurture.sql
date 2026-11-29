-- Two new lead stages (Bastian's PRD "Lead stages and the sales funnel", 5 Oct).
--
-- `outreach_attempted` goes between new and contacted: we called, emailed or
-- messaged, and nobody has spoken or replied yet. Contacted now means a real
-- two-way exchange. `nurture` is outside the order: not now, parked to come
-- back to later. It sits before disqualified, beside the other states that are
-- off the working ladder.
--
-- Enum recreated (house rule: no ALTER TYPE ADD VALUE) via rename and swap, as
-- in 0016. `leads.status` is the only column of this type. Every existing value
-- maps to itself, so no lead changes stage.

ALTER TYPE lead_status RENAME TO lead_status_old;

CREATE TYPE lead_status AS ENUM (
  'new',
  'outreach_attempted',
  'contacted',
  'discovery_booked',
  'discovery_completed',
  'converted',
  'nurture',
  'disqualified'
);

ALTER TABLE leads ALTER COLUMN status DROP DEFAULT;
ALTER TABLE leads
  ALTER COLUMN status TYPE lead_status
  USING (status::text::lead_status);
ALTER TABLE leads ALTER COLUMN status SET DEFAULT 'new';

DROP TYPE lead_status_old;
