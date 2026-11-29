-- Richer contact profile (Bastian, 2026-07-29). Split "Phone" into three
-- labelled numbers plus a LinkedIn URL and a job title. The existing `phone`
-- column stays put as the primary MOBILE line — it (via normalized_phone) is
-- what drives contact dedup and inbound-call attribution, so it is untouched.
-- HQ and Direct are display-only text: HQ is a shared company switchboard, so
-- matching identity on it would wrongly merge colleagues. All nullable, no
-- backfill — existing rows keep their mobile in `phone`.
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS phone_hq text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS phone_direct text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS job_title text;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS linkedin_url text;
