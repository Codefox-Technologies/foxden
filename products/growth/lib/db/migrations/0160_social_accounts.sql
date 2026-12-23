-- Social accounts (lib/social/): the places a post can go, and the network apps an install sets up once.
--
-- A client is one app of a network: one a person set up on Settings, Social networks (LinkedIn's two apps, Meta's app,
-- a posting service's key), or one Growth registered for itself on a Mastodon server. An account is one place posts
-- go: the company's (owner_id NULL) or one person's own (owner_id set), which only that person ever publishes to.
--
-- Every secret is one sealed box (lib/social/box.ts: the shared secretbox over APP_SECRET, with the row's id bound in,
-- so a box copied onto another row does not open). A disconnected account keeps its row, so its posts keep saying
-- where they went, and loses its box. "Expires soon" is read from token_expires_at, never stored.

CREATE TABLE social_clients (
  id text PRIMARY KEY,
  -- 'linkedin' | 'meta' | 'mastodon' | 'service'
  network text NOT NULL,
  -- 'profiles' | 'pages' | 'default', or a Mastodon server's host.
  scope text NOT NULL,
  -- 'person' (pasted on screen) | 'growth' (registered by Growth itself).
  made_by text NOT NULL CONSTRAINT social_clients_made_by_check CHECK (made_by IN ('person', 'growth')),
  client_id text NOT NULL,
  -- The sealed secret, or NULL where the network has none.
  secret_box text,
  -- Non-secret extras: Meta's login configuration id, the posting service's name.
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  state text NOT NULL DEFAULT 'unchecked' CONSTRAINT social_clients_state_check CHECK (state IN ('unchecked', 'works', 'refused')),
  -- The network's words when it refused, trimmed, never a token.
  state_detail text,
  checked_at timestamptz,
  set_by text REFERENCES users(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT social_clients_network_scope_key UNIQUE (network, scope)
);

CREATE TABLE social_accounts (
  id text PRIMARY KEY,
  -- 'bluesky' | 'mastodon' | 'linkedin' | 'facebook' | 'instagram'
  network text NOT NULL,
  kind text NOT NULL CONSTRAINT social_accounts_kind_check CHECK (kind IN ('profile', 'page')),
  -- How a post's bytes travel: straight to the network, through a posting service, or into the practice network.
  route text NOT NULL DEFAULT 'direct' CONSTRAINT social_accounts_route_check CHECK (route IN ('direct', 'service', 'fake')),
  -- NULL: the company's; set: that person's own, published only by them.
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  -- The account as the network names it: a DID, an account id, a person or organization URN, a Page id.
  remote_id text NOT NULL,
  -- As people know it: @larkmoor-supply.example, Larkmoor Supply Co.
  handle text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  profile_url text,
  -- A Mastodon account's server host; a Bluesky account's PDS origin.
  server text,
  -- What this server says where it differs from the network's defaults (a Mastodon server's own limits).
  limits jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The sealed credentials (JSON), NULL once disconnected.
  credential_box text,
  -- When the grant ends and cannot be refreshed (LinkedIn), else NULL.
  token_expires_at timestamptz,
  state text NOT NULL DEFAULT 'connected' CONSTRAINT social_accounts_state_check CHECK (state IN ('connected', 'broken', 'disconnected')),
  -- A reason code (lib/social/words.ts) and the network's own words, never a token.
  broken_reason text,
  broken_detail text,
  broken_at timestamptz,
  -- The last "expires soon" notice, so each stage is said once.
  warned_at timestamptz,
  checked_at timestamptz,
  -- Daily checks in a row the account's server did not answer (three is `server_gone`).
  check_failures integer NOT NULL DEFAULT 0,
  -- Which app granted it.
  client_id text REFERENCES social_clients(id) ON DELETE SET NULL,
  -- Non-secret: the practice network's script in tests, a posting service's account id.
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  connected_by text REFERENCES users(id) ON DELETE SET NULL,
  connected_at timestamptz NOT NULL DEFAULT now(),
  disconnected_by text REFERENCES users(id) ON DELETE SET NULL,
  disconnected_at timestamptz,
  CONSTRAINT social_accounts_disconnected_check CHECK (state <> 'disconnected' OR credential_box IS NULL)
);
-- One live row per account per owner: the same Bluesky account is the company's once, and a person's own once.
CREATE UNIQUE INDEX social_accounts_live_key ON social_accounts (network, remote_id, coalesce(owner_id, '')) WHERE state <> 'disconnected';
CREATE INDEX social_accounts_owner_idx ON social_accounts (owner_id) WHERE state <> 'disconnected';
