-- 0050_auth_codes_auth_time: when the person behind each code last actually signed in to Admin.
--
-- Amendment S4 of docs/assertion-contract.md (16 Nov 2026): a product guarding a sensitive action asks for a fresh
-- sign-in (`prompt=login`, `max_age`) and accepts it only when the assertion's `auth_time` is recent. The code is
-- redeemed server to server, with no cookie, so the time of the Admin sign-in the code was minted under (that
-- session's `created_at`) is recorded on the code here and read back into the assertion at `/api/token`.
--
-- Additive only: one nullable column. Codes from before this migration carry none, and their assertions omit the
-- claim, which a product's step-up refuses (it never assumes a fresh sign-in). Never edit an applied migration;
-- add a new file instead.

ALTER TABLE auth_codes ADD COLUMN auth_time timestamptz;
