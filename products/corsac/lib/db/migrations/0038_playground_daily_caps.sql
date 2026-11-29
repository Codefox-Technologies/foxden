-- 0038_playground_daily_caps: how many PDFs each person uploaded and how many documents each sent on each UTC day,
-- for the playground's per-person daily caps.
--
-- The public playground (PLAYGROUND_MODE=on, lib/playground.ts) gives each person PLAYGROUND_UPLOAD_DAILY_LIMIT uploads
-- and PLAYGROUND_SEND_DAILY_LIMIT sends a UTC day (lib/playground-usage.ts). Like ai_daily_usage (0037) it is one row per
-- (person, day), here per kind as well, its count raised in the same statement that checks it against the cap, so two
-- requests at once cannot both take the last one. Every other install never writes a row.
--
--   playground_daily_usage.kind   'uploads' (a PDF stored) or 'sends' (a document sent)
--   playground_daily_usage.count  how many that day; the cap stops it at the limit
--
-- Rows older than yesterday answer nothing, so the playground's daily retention sweep deletes them.
CREATE TABLE playground_daily_usage (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('uploads', 'sends')),
  count integer NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (user_id, day, kind)
);
