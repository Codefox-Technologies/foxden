-- 0013_mcp_oauth: Pampas becomes its own OAuth 2.1 authorization server for
-- POST /api/mcp, so claude.ai's "Add custom connector" works from the URL
-- alone. The grant logic is `@codefox/shared/mcp/oauth.ts`; these two tables
-- are its OAuthStore (lib/oauth/service.ts). Corsac's 0017 is the same shape.
--
-- The issued access token is NOT a new credential class: the token endpoint
-- mints an ordinary per-user `pfk_` key in api_keys, so pasted keys and
-- OAuth connections authenticate, rate-limit and revoke the same way. Nothing
-- here touches api_keys.

-- Registered public clients: DCR (`mcpc_…` ids) and CIMD (the client_id is the
-- https URL of its metadata document, upserted on fetch). No client_secret:
-- PKCE plus the redirect_uri match protect the exchange.
create table if not exists oauth_clients (
  client_id      text primary key,
  client_name    text not null,
  redirect_uris  text[] not null,
  created_at     timestamptz not null default now()
);

-- Single-use, five-minute authorization codes. Only the code's sha256 is
-- stored; consumed_at is claimed atomically at the token exchange.
create table if not exists oauth_auth_codes (
  id              text primary key,
  code_hash       text not null unique,
  client_id       text not null references oauth_clients(client_id) on delete cascade,
  user_id         text not null references users(id) on delete cascade,
  redirect_uri    text not null,
  code_challenge  text not null,
  scope           text,
  expires_at      timestamptz not null,
  consumed_at     timestamptz,
  created_at      timestamptz not null default now()
);

create index if not exists oauth_auth_codes_client_idx on oauth_auth_codes (client_id);
