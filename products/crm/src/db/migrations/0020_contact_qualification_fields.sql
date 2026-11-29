-- Bastian's Contact fields (#5): the same qualification fields leads carry —
-- Lead Source (sales-tool provenance), Vertical, and Company Size band — so info
-- entered on a lead can carry across when it converts to a contact. Text-backed,
-- validated in the app (see leads/constants). Nullable, no backfill.
-- (Contact Owner is handled with the ownership/assignment work.)
ALTER TABLE contacts
  ADD COLUMN IF NOT EXISTS lead_source text,
  ADD COLUMN IF NOT EXISTS vertical text,
  ADD COLUMN IF NOT EXISTS company_size text;
