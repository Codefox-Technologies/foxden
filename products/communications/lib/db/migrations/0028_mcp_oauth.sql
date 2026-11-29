-- Culpeo becomes the authorization server for its own MCP endpoint, so a client
-- that cannot carry a bearer header — claude.ai's connector dialog has no slot
-- for one — can sign in through the browser instead. Until this, Culpeo was the
-- suite's one key-only MCP server.
--
-- Only the short-lived half of the dance lives here: the registered client and
-- the single-use authorization code. What the dance ends in is an ordinary row
-- in `read_keys`, so an OAuth connection is revoked exactly where a pasted key
-- is (Settings → MCP access) and resolves through the same `resolveReadKey`.

create table if not exists oauth_clients (
  -- `mcpc_…` from dynamic registration, or a client's published CIMD https URL.
  client_id text primary key,
  client_name text not null,
  redirect_uris text[] not null,
  -- sha256 of a confidential client's secret; null means public (PKCE only),
  -- which is every client Culpeo issues today.
  client_secret_hash text,
  created_at timestamptz not null default now()
);

create table if not exists oauth_auth_codes (
  id uuid primary key,
  -- The raw code is never stored: an exchange looks itself up by digest.
  code_hash text not null unique,
  client_id text not null references oauth_clients (client_id) on delete cascade,
  user_id uuid not null references users (id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  scope text,
  expires_at timestamptz not null,
  -- The single-use guarantee: one exchange flips this, and only one can.
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists oauth_auth_codes_client_idx on oauth_auth_codes (client_id);
create index if not exists oauth_auth_codes_expires_idx on oauth_auth_codes (expires_at);
