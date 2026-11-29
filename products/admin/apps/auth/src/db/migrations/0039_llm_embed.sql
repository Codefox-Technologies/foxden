-- 0039_llm_embed: meter embeddings through the gateway.
--
-- `POST /api/llm/embed` (6 Nov 2026: a product's hybrid search, Library's first)
-- turns text into vectors with Admin's key for the embedding model the app's
-- `embed` tier routes to (`modules/llm/audio-routing.ts`, which routes it beside
-- the audio tiers; pricing.ts's EMBEDDING_MODELS are the allowlist). It meters
-- into `llm_usage` like every other gateway route, so embeddings count toward
-- the app's daily and 30-day ceilings and show on /usage. A row is billed by
-- input tokens alone, into the columns a chat row already has
-- (`input_tokens`, `input_rate_micro_usd_per_mtok`), so the only change is the
-- `embed` label on `llm_tier` (ADD VALUE inside the runner's transaction is
-- fine because nothing here uses the new label; IF NOT EXISTS keeps a
-- hand-applied hotfix from failing the run later). No routing row is seeded:
-- `defaultAudioRouting` names the model for every app.
--
-- Additive only. Never edit an applied migration.

ALTER TYPE llm_tier ADD VALUE IF NOT EXISTS 'embed';
