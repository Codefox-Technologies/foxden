-- 0109: the answers kept for an API call sent twice.
--
-- A write on /api/v1 may carry an `Idempotency-Key` (lib/api/rest.ts): the call is done once, and a repeat within a day
-- gets the first answer. The key's name starts with the credential that sent it, so no other caller can read an answer.
-- Rows older than a day go with the daily `jobs.purge`. Additive only.
\chassis api_idempotency@1
