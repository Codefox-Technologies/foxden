-- Cape, 0103: the agent's own rating of how a call sounded, and the provider each sound report was carried by.
--
-- Anselm, 26 Nov 2026: "a call rating feedback feature, and A/B testing with Telnyx". At wrap-up the agent can say how
-- the call sounded (1 to 5) and what was wrong with it (muffled, a delay, an echo, it cut out, noise), one row per
-- agent per call that she can change. Each row and each browser sound report (0097) keeps the phone provider the
-- server ran when it was filed, because a server runs one provider at a time (`CAPE_VOICE_DRIVER`) and an A/B test
-- moves it: days on Twilio, then days on Telnyx, compared by provider. Additive: one new table, one new column.
CREATE TABLE IF NOT EXISTS call_ratings (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  driver text NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  issues text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (interaction_id, user_id)
);

CREATE INDEX IF NOT EXISTS call_ratings_tenant_time ON call_ratings (tenant_id, created_at DESC);

ALTER TABLE call_audio_reports ADD COLUMN IF NOT EXISTS driver text;
