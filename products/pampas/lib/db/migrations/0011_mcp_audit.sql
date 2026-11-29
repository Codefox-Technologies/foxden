-- 0011_mcp_audit: Pampas's producer half of the fleet-wide MCP audit rail.
--
-- Until now the admin console could see and kill MCP traffic in three products
-- (Fennec, Pulse, Arctic) and was blind to two (Corsac, Pampas). "One place to
-- look, one place to kill" was true of half the estate, which is worse than
-- either extreme — an operator reading an empty Pampas row cannot tell "nobody
-- called it" from "we never wired it up".
--
-- The shapes are dictated by @codefox/shared/contracts/mcp-events-client.ts,
-- and are deliberately the SAME six tables Fennec's 0061 and Arctic's SQLite
-- schema carry. Nothing about admin's contract lives in this product beyond
-- the storage below.
--
-- One deliberate divergence from Fennec, worth stating because a reviewer will
-- look for it: a `key.disable` directive does NOT stamp `api_keys`. A `pfk_`
-- key is also the REST credential for /api/v1, and admin's MCP control plane
-- has no business silently killing a customer's REST integration. The disable
-- is recorded in mcp_disabled_keys and consulted on the MCP dispatch path
-- only. Revoking a key outright is still Settings → API keys (`revoked_at`).

create table if not exists mcp_call_out (
  id          text primary key,
  payload     jsonb not null,
  created_at  timestamptz not null default now(),
  posted_at   timestamptz,
  attempts    integer not null default 0,
  last_error  text
);

-- The producer's only hot query: FIFO over unposted rows.
create index if not exists mcp_call_out_pending_idx
  on mcp_call_out (created_at)
  where posted_at is null;

-- The rolling-window ceiling count, which reads (tool, identityRef) out of the
-- payload. Expression index so the per-tool limit stays one index hit rather
-- than a scan of every call this deployment has ever made.
create index if not exists mcp_call_out_window_idx
  on mcp_call_out ((payload ->> 'identityRef'), (payload ->> 'tool'), created_at);

create table if not exists mcp_directive_cursor (
  id          text primary key default 'singleton',
  cursor      text not null default '00000000000000000000',
  updated_at  timestamptz
);

create table if not exists mcp_disabled_keys (
  key_ref     text primary key,
  reason      text,
  applied_at  timestamptz
);

create table if not exists mcp_disabled_identities (
  identity_ref text primary key,
  reason       text,
  applied_at   timestamptz
);

create table if not exists mcp_disabled_tools (
  tool        text primary key,
  reason      text,
  applied_at  timestamptz
);

create table if not exists mcp_tool_call_limits (
  tool          text primary key,
  calls_per_day integer,
  applied_at    timestamptz
);
