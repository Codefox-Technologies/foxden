-- Library, 0007: the AI connection (docs/2026-10-30-library-design.md §12). Library's MCP server at
-- /api/mcp is built like the suite's other six (AGENTS.md, "MCP servers"), and keeps here what that
-- needs to keep:
--
-- 1. `mcp_keys`: a person's own `lbk_` keys, minted and revoked on their settings page, and the key
--    an OAuth connection ends in (so a connection is revoked exactly like a pasted key). Only the
--    key's sha256 is stored; `prefix` is its first twelve characters, for telling keys apart.
--    Revoking stamps `revoked_at` and the key stops working on its next call. A key acts as its
--    person, with nothing more than the person's own rights.
-- 2. `oauth_clients` and `oauth_auth_codes`: the short-lived half of the OAuth 2.1 grant
--    (`packages/shared/src/mcp/oauth.ts`, Library's `OAuthStore` in lib/mcp/oauth.ts). A client is
--    claude.ai's published identity (a CIMD URL) or one that registered itself (`mcpc_`); a code is
--    single use (`consumed_at`) and stored as its hash. Neither is ever read for a reader, so neither
--    carries an organisation: a code names its person, whose organisation the minted key takes.
-- 3. The six tables of the suite's MCP audit rail (`packages/shared/src/mcp/audit-rail.ts`), the same
--    shapes as Corsac's 0021 and Pampas' 0011 (`mcp-audit-schema-parity.test.ts` holds the drizzle
--    mirrors identical). Inert until both halves of the Admin link are set.
-- 4. `space_receipts`: `create_space` carries an idempotency key like every MCP write (§12), so a
--    retried call answers with the space the first call made and never makes two. `write_receipts`
--    (0003) does the same for pages; a space has no page to hang its receipt on.

CREATE TABLE mcp_keys (
  id               text PRIMARY KEY,                             -- key_
  organisation_id  text NOT NULL,
  user_id          text NOT NULL,
  label            text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
  digest_sha256    text NOT NULL UNIQUE CHECK (digest_sha256 ~ '^[0-9a-f]{64}$'),
  prefix           text NOT NULL,
  last_used_at     timestamptz,
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, user_id) REFERENCES users (organisation_id, id)
);
CREATE INDEX mcp_keys_user_idx ON mcp_keys (user_id, created_at DESC);

CREATE TABLE oauth_clients (
  client_id      text PRIMARY KEY,                               -- mcpc_… (DCR) or a CIMD https URL
  client_name    text NOT NULL,
  redirect_uris  text[] NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_auth_codes (
  id              text PRIMARY KEY,                              -- oac_
  code_hash       text NOT NULL UNIQUE,                          -- sha256 hex of the raw code
  client_id       text NOT NULL REFERENCES oauth_clients (client_id) ON DELETE CASCADE,
  user_id         text NOT NULL REFERENCES users (id),
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,
  scope           text,
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- The audit rail. Every tool call appends one row; the request path flushes them to Admin and polls
-- Admin's directives, folded into the four tables below and read before a tool runs.
CREATE TABLE mcp_call_out (
  id          text PRIMARY KEY,                                  -- mco_
  payload     jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  posted_at   timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text
);
CREATE INDEX mcp_call_out_pending_idx ON mcp_call_out (created_at) WHERE posted_at IS NULL;
-- The per-tool daily ceiling counts (identity, tool) over a window.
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
  identity_ref  text PRIMARY KEY,
  reason        text,
  applied_at    timestamptz
);

CREATE TABLE mcp_disabled_tools (
  tool        text PRIMARY KEY,
  reason      text,
  applied_at  timestamptz
);

CREATE TABLE mcp_tool_call_limits (
  tool           text PRIMARY KEY,
  calls_per_day  integer,
  applied_at     timestamptz
);

CREATE TABLE space_receipts (
  organisation_id  text NOT NULL,
  actor_id         text NOT NULL,
  idempotency_key  text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  space_id         text NOT NULL,
  request_hash     text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, actor_id, idempotency_key),
  FOREIGN KEY (organisation_id, actor_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id)
);
