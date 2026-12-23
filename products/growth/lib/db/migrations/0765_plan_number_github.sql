ALTER TABLE plan_numbers
  DROP CONSTRAINT plan_numbers_reader_check,
  DROP CONSTRAINT plan_numbers_check,
  ADD CONSTRAINT plan_numbers_reader_check CHECK (reader IN ('manual', 'https', 'builtin', 'ratio', 'github')),
  ADD CONSTRAINT plan_numbers_credential_check CHECK (credential_box IS NULL OR reader IN ('manual', 'https', 'github')),
  ADD CONSTRAINT plan_numbers_github_schedule CHECK (reader <> 'github' OR
    interval_minutes >= CASE WHEN config->>'figure' = 'response' THEN 1440 ELSE 60 END),
  ADD CONSTRAINT plan_numbers_github_traffic CHECK (reader <> 'github' OR archived_at IS NOT NULL OR
    credential_box IS NOT NULL OR config->>'figure' NOT IN ('visitors', 'referrer', 'clones'));
