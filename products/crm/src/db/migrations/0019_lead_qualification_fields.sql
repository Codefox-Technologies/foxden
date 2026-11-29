-- Bastian's New Lead fields (#1): the sales-tool Lead Source (distinct from the
-- intake `source`), the industry Vertical, and the Company Size band. Text-backed
-- and validated in the app (same pattern as disqualified_reason_code) so the
-- option lists stay cheap to extend. Nullable, no backfill.
ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS lead_source text,
  ADD COLUMN IF NOT EXISTS vertical text,
  ADD COLUMN IF NOT EXISTS company_size text;
