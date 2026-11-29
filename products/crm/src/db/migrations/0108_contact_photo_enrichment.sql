ALTER TABLE contacts ADD COLUMN avatar_source jsonb;
ALTER TABLE contacts ADD COLUMN avatar_checked_at timestamptz;
