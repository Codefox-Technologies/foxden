-- Ad platforms, connections and ad accounts (lib/paid/accounts.ts, lib/paid/connect.ts).
--
-- A platform app is what the server holds for a platform (Settings, Ad platforms): Microsoft's developer token, the
-- LinkedIn ads app, Meta's ads login configuration id. Google needs none (the suite's client); Meta's app is social's.
-- A connection is a grant: a person's sign-in at a platform (or the practice platform, which never leaves the box). An
-- ad account is one account at a platform the company chose to use; a practice account stands in for one of the four
-- (its `platform`), on a connection whose platform is `practice`.
--
-- Every secret is one sealed box (lib/paid/box.ts: the shared secretbox over APP_SECRET, with the row's id bound in, so
-- a box copied onto another row does not open). A disconnected connection keeps its row and loses its box. A connect
-- flow's state is single use: its row is marked used by the callback that consumes it.

CREATE TABLE ad_platform_apps (
  id text PRIMARY KEY,
  platform text NOT NULL CONSTRAINT ad_platform_apps_platform_key UNIQUE CONSTRAINT ad_platform_apps_platform_check CHECK (platform IN ('microsoft', 'linkedin', 'meta')),
  client_id text NOT NULL DEFAULT '',
  -- Sealed; never answered.
  secret_box text,
  -- Non-secret extras: Meta's ads login configuration id.
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'unchecked' CONSTRAINT ad_platform_apps_state_check CHECK (state IN ('unchecked', 'works', 'refused')),
  state_detail text,
  checked_at timestamptz,
  set_by text REFERENCES users(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ad_connections (
  id text PRIMARY KEY,
  platform text NOT NULL CONSTRAINT ad_connections_platform_check CHECK (platform IN ('google', 'meta', 'linkedin', 'microsoft', 'practice')),
  kind text NOT NULL CONSTRAINT ad_connections_kind_check CHECK (kind IN ('sign_in', 'conversions_token')),
  -- The login's address or name, or "Conversions API token".
  label text NOT NULL,
  -- Sealed; null once disconnected.
  credential_box text,
  scopes text[] NOT NULL DEFAULT '{}',
  token_expires_at timestamptz,
  -- LinkedIn's refresh token year.
  grant_expires_at timestamptz,
  state text NOT NULL DEFAULT 'connected' CONSTRAINT ad_connections_state_check CHECK (state IN ('connected', 'broken', 'disconnected')),
  broken_reason text,
  broken_at timestamptz,
  warned_at timestamptz,
  checked_at timestamptz,
  connected_by text REFERENCES users(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_by text REFERENCES users(id) ON DELETE SET NULL,
  disconnected_at timestamptz,
  CONSTRAINT ad_connections_disconnected_check CHECK (state <> 'disconnected' OR credential_box IS NULL)
);

CREATE TABLE ad_accounts (
  id text PRIMARY KEY,
  connection_id text NOT NULL REFERENCES ad_connections(id) ON DELETE CASCADE,
  -- The platform the account is on (a practice account: the one it stands in for).
  platform text NOT NULL CONSTRAINT ad_accounts_platform_check CHECK (platform IN ('google', 'meta', 'linkedin', 'microsoft')),
  -- Customer id, act_ id, sponsoredAccount id, account id, or a dataset id.
  remote_id text NOT NULL,
  -- Google: the manager account the call goes through.
  login_id text,
  name text NOT NULL,
  currency text,
  time_zone text,
  uses text[] NOT NULL DEFAULT '{audiences,conversions,spend}',
  -- Google's and Microsoft's customer-list terms, ticked by a person who can manage Growth for the company.
  terms_accepted_by text REFERENCES users(id) ON DELETE SET NULL,
  terms_accepted_at timestamptz,
  state text NOT NULL DEFAULT 'ready' CONSTRAINT ad_accounts_state_check CHECK (state IN ('ready', 'needs_terms', 'not_eligible', 'exclusions_only', 'broken', 'removed')),
  -- The platform's words, trimmed, never a token.
  state_detail text,
  checked_at timestamptz,
  -- Non-secret: the practice platform's script in tests and the demo.
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX ad_accounts_live_key ON ad_accounts (platform, remote_id) WHERE state <> 'removed';
CREATE INDEX ad_accounts_connection_idx ON ad_accounts (connection_id);

-- A connect flow's state, single use: started by one person for one platform, consumed once by its callback.
CREATE TABLE ad_connect_states (
  nonce text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform text NOT NULL,
  -- The connection a reconnect is for, or null.
  connection_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  used_at timestamptz
);
CREATE INDEX ad_connect_states_created_idx ON ad_connect_states (created_at);
