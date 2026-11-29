-- Cape Calls — 0085: the MCP server (CC-25).
--
-- Cape is the last den product without an MCP server. Its keys need no table of their own: `api_keys` has stood in
-- 0001_chassis since the start, unused, with the shape the suite's key store (`@codefox/shared/keys/api-keys.ts`)
-- drives — a sha256 digest, the owner, `read` / `readwrite` scope, last use and a revoke stamp. A `cck_` key minted in
-- Admin → MCP access is a row there; a key acts as its owner, so it needs no tenant or role column either (a role read
-- at mint time would outlive a demotion).
--
-- What is new is Cape's producer half of the fleet-wide MCP audit rail: the same six tables Corsac's 0021 and Pampas
-- carry (`packages/shared/tests/mcp-audit-schema-parity.test.ts` holds the Drizzle side identical). Every MCP call
-- appends an outbox row Codefox Admin collects; Admin's directives (disable a key, a person, a tool; a daily ceiling)
-- are folded here and read before a tool runs. Inert until CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET are set.
--
-- Nothing existing changes: no row is touched, and no key exists until an admin mints one.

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

-- The per-tool daily ceiling counts (identityRef, tool) out of the payload over a rolling window.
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

-- The admin list of keys is newest first per owner.
CREATE INDEX api_keys_created_by_idx ON api_keys (created_by, created_at DESC);
