-- 0054_llm_image: meter pictures through the gateway.
--
-- `POST /api/llm/image` (2 Dec 2026: Growth's pictures for emails, the first
-- caller) turns a prompt into one picture with Admin's key for the image model
-- the app's `image` tier routes to (`modules/llm/audio-routing.ts`, which routes
-- it beside the audio and embed tiers; pricing.ts's IMAGE_MODELS are the
-- allowlist). It meters into `llm_usage` like every other gateway route, so
-- pictures count toward the app's daily and 30-day ceilings and show on /usage.
--
-- Two changes: the `image` label on `llm_tier` (ADD VALUE inside the runner's
-- transaction is fine because nothing here uses the new label; IF NOT EXISTS
-- keeps a hand-applied hotfix from failing the run later), and `images`, how
-- many pictures a row billed: null on every other row, as `audio_ms` and
-- `speech_chars` are. The price per picture is the row's `cost_micro_usd`; the
-- prompt and the picture are never stored. No routing row is seeded:
-- `defaultAudioRouting` names the model for every app.
--
-- Additive only. Never edit an applied migration.

ALTER TYPE llm_tier ADD VALUE IF NOT EXISTS 'image';
ALTER TABLE llm_usage ADD COLUMN IF NOT EXISTS images integer;
