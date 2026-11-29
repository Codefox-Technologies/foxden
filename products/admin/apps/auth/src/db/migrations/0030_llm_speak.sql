-- 0030_llm_speak: meter text-to-speech through the gateway.
--
-- `POST /api/llm/speak` (Cape Calls' AI-voiced caller prompts, 20 Oct 2026)
-- sends text to Canopy Labs' Orpheus on Groq with Admin's Groq key, the same
-- key `/api/llm/transcribe` uses. It meters into `llm_usage` like every other
-- gateway route, so a speech request counts toward the app's daily and 30-day
-- ceilings and shows on /usage. Same shape as 0029:
--
--  - the `speak` label on `llm_tier` (ADD VALUE inside the runner's
--    transaction is fine because nothing here uses the new label; IF NOT
--    EXISTS keeps a hand-applied hotfix from failing the run later). No
--    routing row is seeded and the console offers no `speak` tier: the request
--    names its model and voice, allowlisted by pricing.ts's SPEECH_MODELS.
--  - how many characters a row was billed for, and the per-million-character
--    rate it was priced at — the speech twin of 0029's audio columns, kept so a
--    later price change does not rewrite a historical row. Both NULL on every
--    other row. Numbers only: `llm_usage` still carries no content column
--    (tests/integration/schema.test.ts enumerates them).
--
-- Additive only. Never edit an applied migration.

ALTER TYPE llm_tier ADD VALUE IF NOT EXISTS 'speak';

ALTER TABLE llm_usage
  ADD COLUMN IF NOT EXISTS speech_chars integer,
  ADD COLUMN IF NOT EXISTS speech_rate_micro_usd_per_million_chars bigint;
