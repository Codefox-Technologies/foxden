-- 0023_llm_tier_decide: add the `decide` label to the llm_tier enum.
--
-- `decide` is the classifier tier — shared's `ClassifyTier`, served by
-- `POST /api/llm/classify` (TypeSafe's Jev, `jev-1.13.0`). It is deliberately
-- NOT a `ModelTier`: no completion can route to it and no classify call can
-- route to a chat model (policy.ts). It shares `llm_tier` because it shares
-- the two columns that type uses: `llm_usage.tier` (so a classify call meters
-- into the same ledger, counts toward the same per-app ceilings and shows on
-- /usage) and `llm_routing_policy.tier` (so an operator can re-point `decide`
-- from the console like any other tier).
--
-- Without this label the FIRST classify call fails at the usage insert.
-- Same shape and reasoning as 0008: ADD VALUE inside the runner's transaction
-- is fine because nothing here uses the new label; IF NOT EXISTS keeps a
-- hand-applied hotfix from failing the checksum-ledgered run later.
--
-- Additive only. No routing seed rows: `decide` runs on policy.ts's
-- compile-time default until an operator says otherwise.

ALTER TYPE llm_tier ADD VALUE IF NOT EXISTS 'decide';
