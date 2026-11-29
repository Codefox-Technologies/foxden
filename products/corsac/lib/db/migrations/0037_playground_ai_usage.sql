-- 0037_playground_ai_usage: how many AI calls each person made on each UTC day, for the playground's daily cap.
--
-- The public playground (PLAYGROUND_MODE=on, lib/playground.ts) gives each person PLAYGROUND_AI_DAILY_LIMIT AI calls
-- a UTC day (lib/ai/usage.ts). Corsac had no record of AI calls per person, so this is the smallest one that answers
-- the question: one row per (person, day), its count raised in the same statement that checks it against the cap,
-- so two calls at once cannot both take the last one. Every other install never writes a row.
--
--   ai_daily_usage.day    the UTC calendar day of the calls
--   ai_daily_usage.calls  calls made that day; the cap stops it at the limit
--
-- Rows older than yesterday answer nothing, so the playground's daily retention sweep deletes them.
CREATE TABLE ai_daily_usage (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  calls integer NOT NULL DEFAULT 0 CHECK (calls >= 0),
  PRIMARY KEY (user_id, day)
);
