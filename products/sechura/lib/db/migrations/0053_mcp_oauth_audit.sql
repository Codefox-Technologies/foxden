-- Work layer, 0053: MCP over OAuth and the MCP audit rail (Phase 6 lane MO, decision O-13).
--
-- 1. The OAuth 2.1 authorization server for POST /api/mcp. The grant itself
--    (DCR, CIMD, PKCE S256, single-use codes, hand-made clients) is
--    @codefox/shared/mcp/oauth.ts; these two tables are its OAuthStore
--    (lib/mcp/oauth/store.ts). Pampas' 0013 + 0014 and Corsac's 0017 + 0024
--    are the same shape, in this product's singular naming.
--
--    The access token the dance ends in is NOT a new credential class: the
--    token endpoint mints an ordinary per-person `swk_` row in api_key on the
--    `oauth` channel (0004 reserved it), so an OAuth connection authenticates,
--    rate-limits and is revoked exactly like a pasted key. Nothing here
--    touches api_key.

-- Registered clients: DCR (`mcpc_…` ids), CIMD (the client_id is the https URL
-- of its metadata document, upserted on fetch) and clients an admin makes by
-- hand (`manual`). client_secret_hash is the sha256 of a hand-made
-- confidential client's secret; null for every public client, which PKCE
-- alone protects.
CREATE TABLE oauth_client (
  client_id           text PRIMARY KEY,
  client_name         text NOT NULL,
  redirect_uris       text[] NOT NULL,
  client_secret_hash  text,
  manual              boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- Single-use, five-minute authorization codes. Only the code's sha256 is
-- stored; consumed_at is claimed atomically at the token exchange. A code
-- belongs to the person who consented (principal_id), and goes with them.
CREATE TABLE oauth_auth_code (
  id              uuid PRIMARY KEY,
  code_hash       text NOT NULL UNIQUE,
  client_id       text NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
  principal_id    uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,
  scope           text,
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX oauth_auth_code_client_idx ON oauth_auth_code (client_id);

-- 2. The producer half of the fleet-wide MCP audit rail
--    (@codefox/shared/mcp/audit-rail.ts, wired in lib/mcp/directives.ts).
--    The SAME six tables as Corsac's 0021 and Pampas' 0011, column for column:
--    packages/shared/tests/mcp-audit-schema-parity.test.ts compares the
--    Drizzle mirrors (lib/db/schema/mcp-audit.ts). Like Corsac and Pampas, a
--    `key.disable` directive does not stamp api_key: a `swk_` key is also the
--    /api/v1 credential, and the MCP control plane must not silently end a
--    REST integration. Revoking a key outright stays with its holder or an admin.

CREATE TABLE mcp_call_out (
  id          text PRIMARY KEY,
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  posted_at   timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text
);

-- The producer's only hot query: FIFO over unposted rows.
CREATE INDEX mcp_call_out_pending_idx ON mcp_call_out (created_at) WHERE posted_at IS NULL;

-- The rolling-window ceiling count reads (identityRef, tool) out of the payload.
CREATE INDEX mcp_call_out_window_idx ON mcp_call_out ((payload ->> 'identityRef'), (payload ->> 'tool'), created_at);

CREATE TABLE mcp_directive_cursor (
  id          text PRIMARY KEY DEFAULT 'singleton',
  cursor      text NOT NULL DEFAULT '00000000000000000000',
  updated_at  timestamptz
);

CREATE TABLE mcp_disabled_keys (
  key_ref     text PRIMARY KEY,
  reason      text,
  applied_at  timestamptz
);

CREATE TABLE mcp_disabled_identities (
  identity_ref text PRIMARY KEY,
  reason       text,
  applied_at   timestamptz
);

CREATE TABLE mcp_disabled_tools (
  tool        text PRIMARY KEY,
  reason      text,
  applied_at  timestamptz
);

CREATE TABLE mcp_tool_call_limits (
  tool          text PRIMARY KEY,
  calls_per_day integer,
  applied_at    timestamptz
);
