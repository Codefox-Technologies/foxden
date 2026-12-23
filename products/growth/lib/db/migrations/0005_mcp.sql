-- Growth, 0005: what Growth's MCP server keeps (lib/mcp/). The server at /api/mcp is the `foxden` gateway's backend
-- only (packages/shared/src/mcp/AGENTS.md): its one credential is the gateway's 60-second suite token, so Growth keeps
-- no MCP keys and no OAuth tables. Nobody connects to it directly, and nothing here is a way in.
--
-- The six tables of the suite's MCP audit rail (`packages/shared/src/mcp/audit-rail.ts`, wired in lib/mcp/directives.ts),
-- the same shapes as Pampas' 0011, Corsac's 0021 and Library's 0007: every tool call appends a `mcp_call_out` row,
-- flushed to Foxden Admin, and Admin's directives fold into the `mcp_disabled_*` and `mcp_tool_call_limits` tables,
-- read before a tool runs. Inert until both halves of the Admin link are set.
--
-- Additive only. Never edit an applied migration; add a new file instead.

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

-- The rolling-window ceiling count, which reads (tool, identityRef) out of the payload.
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
