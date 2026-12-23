ALTER TABLE listening_settings ADD COLUMN IF NOT EXISTS intents text[] NOT NULL DEFAULT '{}';
ALTER TABLE watch_items ADD COLUMN IF NOT EXISTS inbox_intents text[] NOT NULL DEFAULT '{}';
ALTER TABLE watch_items DROP CONSTRAINT IF EXISTS watch_items_to_inbox_check;
ALTER TABLE watch_items ADD CONSTRAINT watch_items_to_inbox_check CHECK (to_inbox IN ('all', 'unhappy', 'intents', 'none'));
ALTER TABLE mentions ADD COLUMN IF NOT EXISTS intent text;
-- A repeated request can return a cached numeric answer. Keep its choices in the original order.
ALTER TABLE listening_ai_runs ADD COLUMN IF NOT EXISTS intents text[] NOT NULL DEFAULT '{}';
-- Intake may add watch matches and the sweep may remove mentions between attempts.
ALTER TABLE listening_ai_runs ADD COLUMN IF NOT EXISTS watch_order text[];
ALTER TABLE listening_ai_runs ADD COLUMN IF NOT EXISTS mention_order text[];
