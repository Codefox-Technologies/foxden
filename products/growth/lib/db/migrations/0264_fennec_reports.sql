-- Revenue (lib/revenue/fennec-report.ts): what has been put on Fennec's timeline. A known person's visits of one UTC day
-- go as one entry once the day is over, and a sign-up as one entry; each row notes when it went, so a pass sends only
-- what has not gone. Fennec takes each once however often it arrives, so a pass that dies before noting it is safe.

ALTER TABLE site_visits ADD COLUMN fennec_reported_at timestamptz;
ALTER TABLE touches ADD COLUMN fennec_reported_at timestamptz;
CREATE INDEX site_visits_unreported_idx ON site_visits (started_at) WHERE fennec_reported_at IS NULL AND contact_id IS NOT NULL;
CREATE INDEX touches_unreported_idx ON touches (at) WHERE fennec_reported_at IS NULL AND kind IN ('signup', 'referral');
