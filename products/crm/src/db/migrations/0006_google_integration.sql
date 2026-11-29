-- 0006_google_integration: per-user Google OAuth connections (encrypted
-- token cache), contact avatars from the People API, and the team-wide
-- engagement rollup snapshot.

CREATE TABLE google_connections (
  user_id       text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  account_email text,
  token_cache   text NOT NULL,
  scopes        text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE contacts ADD COLUMN avatar_url text;

CREATE TABLE company_engagement (
  company_id       text PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
  messages_90d     integer NOT NULL DEFAULT 0,
  inbound_90d      integer NOT NULL DEFAULT 0,
  outbound_90d     integer NOT NULL DEFAULT 0,
  last_inbound_at  timestamptz,
  last_outbound_at timestamptz,
  score            integer NOT NULL DEFAULT 0,
  computed_at      timestamptz NOT NULL DEFAULT now()
);
