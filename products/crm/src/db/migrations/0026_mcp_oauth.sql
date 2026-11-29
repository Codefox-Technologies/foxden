-- OAuth 2.1 authorization for the Fennec MCP server. The CRM acts as its own
-- authorization server so Claude Code's interactive "authenticate" flow works:
-- a teammate signs in via the browser (Google SSO / crm_session) and the issued
-- access token is a per-user MCP API key (mcp_api_keys) — no manual key pasting,
-- same hashed/revocable/per-user model. See docs/mcp-server.md.

-- Dynamically-registered public clients (RFC 7591). No client_secret: PKCE +
-- exact redirect_uri match protect the exchange. client_id is unguessable.
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id text PRIMARY KEY,
  client_name text NOT NULL,
  redirect_uris text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Short-lived, single-use authorization codes (RFC 6749 + PKCE RFC 7636). Only
-- the code's HMAC hash is stored (keyed by APP_SECRET). consumed_at is flipped
-- atomically at exchange; code_challenge is the client's S256 challenge.
CREATE TABLE IF NOT EXISTS oauth_auth_codes (
  id text PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  scope text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_auth_codes_client_idx ON oauth_auth_codes (client_id);
