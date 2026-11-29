-- Bastian's Win-Back Hub (#4): when an Opportunity is marked Closed Lost it stays
-- closed and moves out of the active pipeline into the Win-Back Hub for warm
-- re-prospecting. Capture the qualitative loss context on the closed-lost record
-- so the team can review it and adjust the approach before re-engaging. Lost
-- reason + opportunity owner already exist on `deals`; these add the rest. A
-- genuine re-engagement later creates a NEW opportunity — the closed-lost row
-- stays unchanged. All nullable, no backfill.
ALTER TABLE deals
  ADD COLUMN IF NOT EXISTS detailed_explanation text,
  ADD COLUMN IF NOT EXISTS objections text,
  ADD COLUMN IF NOT EXISTS competitor text,
  ADD COLUMN IF NOT EXISTS previous_proposal text,
  ADD COLUMN IF NOT EXISTS what_would_change text,
  ADD COLUMN IF NOT EXISTS suggested_winback_date date;
