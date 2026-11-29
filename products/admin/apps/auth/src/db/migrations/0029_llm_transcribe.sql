-- 0029_llm_transcribe: meter speech-to-text through the gateway.
--
-- `POST /api/llm/transcribe` (Cape Calls' call transcripts, 19 Oct 2026) sends
-- audio to Whisper on Groq with the one Groq key in the estate, Admin's. It
-- meters into the same `llm_usage` ledger as /complete and /classify, so a
-- transcription counts toward the app's daily and 30-day ceilings and shows on
-- /usage — which needs two things this table did not have:
--
--  - the `transcribe` label on `llm_tier` (same shape and reasoning as 0008 and
--    0023: ADD VALUE inside the runner's transaction is fine because nothing
--    here uses the new label; IF NOT EXISTS keeps a hand-applied hotfix from
--    failing the checksum-ledgered run later). `llm_routing_policy.tier` shares
--    the type, but no routing row is seeded and the console offers no
--    `transcribe` tier: the request names its model, allowlisted by
--    pricing.ts's TRANSCRIPTION_MODELS.
--  - how much audio a row was billed for, and the per-hour rate it was priced
--    at — the audio twin of the four per-Mtok rate snapshots, kept for the same
--    reason (a later price change must not rewrite a historical row). Both
--    NULL on every token-metered row. Numbers only: `llm_usage` still carries
--    no content column (tests/integration/schema.test.ts enumerates them).
--
-- Additive only. Never edit an applied migration.

ALTER TYPE llm_tier ADD VALUE IF NOT EXISTS 'transcribe';

ALTER TABLE llm_usage
  ADD COLUMN IF NOT EXISTS audio_ms integer,
  ADD COLUMN IF NOT EXISTS audio_rate_micro_usd_per_hour bigint;
