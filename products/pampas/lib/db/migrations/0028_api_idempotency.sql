-- Pampas, 0028: the answers kept for an API call sent twice.
--
-- A POST on /api/v1 may carry an `Idempotency-Key` (lib/api/idempotency.ts): the call is done once, and a repeat within
-- a day gets the first answer. A stored answer is ids and counts, never a respondent's address or answers. Rows older
-- than a day go with the daily maintenance job.
--
-- Additive only: one new table, as the suite defines it once for every product (packages/shared/src/db/chassis.mjs).
\chassis api_idempotency@1
