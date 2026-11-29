-- 0037_suite_run_without_asking: the `codefox` gateway answers a product's
-- confirm prompt for the person ("run without asking") only for organisations
-- that opted in.
--
-- Until now it did so for everybody, from a constant in the gateway (#2235).
-- The 4 Nov 2026 pre-launch review asked for it to be an opt-in per
-- organisation. The setting lives in `orgs.settings` (jsonb, present since the
-- first migration for exactly this) under `suiteRunWithoutAsking`; an absent key
-- is off, so every organisation created from now on asks.
--
-- Organisations that exist at this migration already relied on the old
-- behaviour (scheduled runs included), so they are set to `true` and nothing
-- changes for them until an owner turns it off on the organisation's page.
-- Re-running is harmless: the key is only ever set to true here, for rows that
-- do not hold a value yet.
--
-- Additive only: no column or table changes. Never edit an applied migration.

UPDATE orgs
SET settings = settings || '{"suiteRunWithoutAsking": true}'::jsonb
WHERE NOT (settings ? 'suiteRunWithoutAsking');
