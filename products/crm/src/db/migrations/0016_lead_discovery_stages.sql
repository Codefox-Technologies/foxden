-- Split the lead Discovery stage into Discovery Booked → Discovery Completed
-- (Bastian, 2026-07-29), for finer pipeline tracking. Convert-to-a-deal now
-- happens from Discovery Completed (see the app). Enum recreated (house rule:
-- no ALTER TYPE ADD VALUE) via rename + swap; existing `discovery` leads map to
-- `discovery_booked` (the entry sub-stage). No rows lost.

ALTER TYPE lead_status RENAME TO lead_status_old;

CREATE TYPE lead_status AS ENUM (
  'new',
  'contacted',
  'discovery_booked',
  'discovery_completed',
  'converted',
  'disqualified'
);

ALTER TABLE leads ALTER COLUMN status DROP DEFAULT;
ALTER TABLE leads
  ALTER COLUMN status TYPE lead_status
  USING (CASE status::text WHEN 'discovery' THEN 'discovery_booked' ELSE status::text END::lead_status);
ALTER TABLE leads ALTER COLUMN status SET DEFAULT 'new';

DROP TYPE lead_status_old;
