-- Fennec producer for the fleet-wide MCP audit rail. Every MCP tool call gets
-- one outbox row (transactional with the dispatch), a worker flushes them to
-- admin, and admin publishes desired-state directives back that we reconcile
-- into these tables. See @codefox/shared/contracts/mcp-events-client.ts and
-- ../modules/mcp-directives/service.ts.

-- The outbox admin's producer contract reads from. Grows by one row per MCP
-- tool call; a background worker POSTs pending rows and stamps `posted_at`.
CREATE TABLE IF NOT EXISTS mcp_call_out (
  id text PRIMARY KEY,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  posted_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);

-- The producer contract's readPending(limit) is FIFO over pending rows. Nulls
-- first ⇒ un-posted rows sort before posted, then by creation order. A partial
-- index would be tighter but every retry after `recordFailure` still touches
-- pending rows, so a full-table one keeps posted-then-cleaned inspection cheap.
CREATE INDEX IF NOT EXISTS mcp_call_out_pending_idx
  ON mcp_call_out (posted_at NULLS FIRST, created_at);

-- Single-row cursor for the directive stream. The applier CAS'es this after a
-- successful poll — same catch-up rule as the access feed's cursor.
CREATE TABLE IF NOT EXISTS mcp_directive_cursor (
  id text PRIMARY KEY DEFAULT 'singleton',
  cursor text NOT NULL DEFAULT '00000000000000000000',
  updated_at timestamptz
);
INSERT INTO mcp_directive_cursor (id) VALUES ('singleton') ON CONFLICT DO NOTHING;

-- Desired-state reconciled from admin's directive stream. Each row is the fact
-- "admin last said this key/identity/tool is disabled" — the shape the request
-- handler reads via readDirectiveState + shouldRefuseMcpCall. Rows disappear
-- on the matching *.enable directive (idempotent applier).
CREATE TABLE IF NOT EXISTS mcp_disabled_keys (
  key_ref text PRIMARY KEY,
  reason text,
  applied_at timestamptz
);

CREATE TABLE IF NOT EXISTS mcp_disabled_identities (
  identity_ref text PRIMARY KEY,
  reason text,
  applied_at timestamptz
);

CREATE TABLE IF NOT EXISTS mcp_disabled_tools (
  tool text PRIMARY KEY,
  reason text,
  applied_at timestamptz
);

-- Per-tool rolling-day ceiling — the runaway-loop backstop. NULL calls_per_day
-- means "unset" (uncapped), matching `app.limit.set` with `callsPerDay: null`.
CREATE TABLE IF NOT EXISTS mcp_tool_call_limits (
  tool text PRIMARY KEY,
  calls_per_day integer,
  applied_at timestamptz
);

-- A `key.disable` directive parks the key without revoking it — the token
-- stays valid so admin can re-enable, but every call is refused with
-- `key_disabled`. Distinct from `revoked_at` (which auth already blocks on).
ALTER TABLE mcp_api_keys ADD COLUMN IF NOT EXISTS disabled_at timestamptz;
