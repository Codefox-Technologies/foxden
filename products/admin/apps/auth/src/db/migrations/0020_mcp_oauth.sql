-- 0020_mcp_oauth: an OAuth 2.1 authorization server in front of this console's
-- own MCP endpoint (POST /api/mcp), so claude.ai's "Add custom connector" can
-- connect by pasting the URL. Alongside the pasted `cfa_` keys, not instead:
-- the token endpoint mints an ordinary `cfa_` key into `mcp_api_keys`, so an
-- OAuth connection authenticates and is revoked exactly like a pasted one.
--
-- Named `mcp_oauth_*` because `oauth_clients` and `auth_codes` already exist
-- and belong to the suite IdP (products logging people in). An anonymously
-- registered MCP client must never share a table with `recall` or `fennec`.
--
-- Additive only: no existing table is altered.
-- Never edit an applied migration; add a new file instead.

-- Public clients: Dynamic Client Registration (`mcpc_…`) or a Client ID
-- Metadata Document written through after fetch (client_id is its https URL).
-- No client_secret: PKCE + the redirect-URI allowlist protect the exchange.
CREATE TABLE mcp_oauth_clients (
  client_id text PRIMARY KEY,
  client_name text NOT NULL,
  redirect_uris text[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Single-use, five-minute codes. Only the sha256 of the code is stored, and
-- consumed_at is flipped by a guarded UPDATE so a replay loses the race.
CREATE TABLE mcp_oauth_codes (
  id text PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES mcp_oauth_clients(client_id) ON DELETE CASCADE,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  scope text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX mcp_oauth_codes_client_idx ON mcp_oauth_codes(client_id);
