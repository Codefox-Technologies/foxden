-- 0071: the answers kept for a public API call sent twice.
--
-- A call on /api/v1 may carry an `Idempotency-Key` (src/app/api/v1): it is made once, and a repeat within a day gets the
-- first answer. Rows older than a day go with the hourly sweep. Additive only.
\chassis api_idempotency@1
