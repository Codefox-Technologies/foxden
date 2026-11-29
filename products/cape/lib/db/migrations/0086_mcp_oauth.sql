-- Cape Calls — 0086: browser sign-in for the MCP server (CC-25).
--
-- 0085 let a client connect with a `cck_` key an admin minted. This lets it connect the way every other suite server
-- does: `claude mcp add cape --transport http <origin>/api/mcp`, or a claude.ai custom connector, with no key — the
-- person signs in to Cape in the browser (password, or Continue with Codefox) and approves the client. Cape is its own
-- OAuth 2.1 authorization server (`@codefox/shared/mcp/oauth`: authorization code + PKCE S256; clients by dynamic
-- registration or by Client ID Metadata Document), and the access token it issues IS a `cck_` key of that person in
-- `api_keys` — so an OAuth connection authenticates, carries the person's role and is revoked exactly like a pasted key.
--
-- The two tables are Corsac's 0017 (and its later secret column): the clients, and short-lived single-use codes stored
-- only as their sha256. Nothing existing changes.

CREATE TABLE oauth_clients (
  client_id          text PRIMARY KEY,
  client_name        text NOT NULL,
  redirect_uris      text[] NOT NULL,
  -- A client made by hand as confidential would carry its secret's sha256; dynamic and CIMD clients are public (null).
  client_secret_hash text,
  created_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_auth_codes (
  id             text PRIMARY KEY,
  code_hash      text NOT NULL UNIQUE,
  client_id      text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id        text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  scope          text,
  expires_at     timestamptz NOT NULL,
  consumed_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX oauth_auth_codes_client_idx ON oauth_auth_codes (client_id);
