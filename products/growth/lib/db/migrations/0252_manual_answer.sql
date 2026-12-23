ALTER TABLE mentions
  ADD COLUMN manual_answer_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN manual_answer_at timestamptz,
  ADD COLUMN manual_answer_url text,
  ADD CONSTRAINT manual_answer_complete CHECK (
    (manual_answer_at IS NULL AND manual_answer_url IS NULL AND manual_answer_by IS NULL)
    OR (manual_answer_at IS NOT NULL AND manual_answer_url IS NOT NULL AND manual_answer_url ~ '^https://[^/@?#[:space:]]+([/?#]|$)')
  );
