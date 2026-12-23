ALTER TABLE listening_settings
  ADD COLUMN IF NOT EXISTS watch_items_limit integer NOT NULL DEFAULT 30 CHECK (watch_items_limit > 0),
  ADD COLUMN IF NOT EXISTS watch_words_limit integer NOT NULL DEFAULT 100 CHECK (watch_words_limit > 0);

-- A single kind can now grow past the smallint position range.
ALTER TABLE watch_items ALTER COLUMN position TYPE integer;
