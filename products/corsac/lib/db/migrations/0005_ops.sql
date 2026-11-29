ALTER TABLE documents ADD COLUMN reminder_cap integer;
ALTER TABLE recipients ADD COLUMN last_reminded_at timestamptz;

CREATE TABLE email_bounces (
  email text PRIMARY KEY,            -- always lowercased
  bounce_type text,
  last_bounce_at timestamptz NOT NULL DEFAULT now()
);

-- T6 stores sha256(token) as sessions.id; existing raw-token rows can never
-- match a hashed lookup again. Users re-login (no production users yet).
DELETE FROM sessions;
