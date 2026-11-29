-- Structured disqualify reason: a short reason code alongside the free-text note,
-- so "why we lose leads" becomes a report. Nullable and additive — existing
-- disqualified leads keep their free-text reason and read as unspecified.
ALTER TABLE leads ADD COLUMN disqualified_reason_code text;
