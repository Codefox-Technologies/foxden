-- 0031_mcp_audit_rail: Culpeo joins the fleet-wide MCP audit rail (`packages/shared/src/mcp/audit-rail.ts`), the
-- same six tables Corsac, Pampas, Library and Cape carry. Every MCP tool call appends one outbox row that Codefox
-- Admin collects; Admin's directives (disable a key, a person or a tool; cap a tool's daily calls) are folded into
-- the four tables below and read before a tool runs. Inert until CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET
-- are both set, the pair the access feed already uses: with neither, nothing is written here.
create table if not exists mcp_call_out (
  id          text primary key,
  payload     jsonb not null,
  created_at  timestamptz not null default now(),
  posted_at   timestamptz,
  attempts    integer not null default 0,
  last_error  text
);

-- The producer's only hot query: FIFO over unposted rows.
create index if not exists mcp_call_out_pending_idx on mcp_call_out (created_at) where posted_at is null;

-- The per-tool daily ceiling counts (identityRef, tool) out of the payload over a rolling window.
create index if not exists mcp_call_out_window_idx on mcp_call_out ((payload ->> 'identityRef'), (payload ->> 'tool'), created_at);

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
